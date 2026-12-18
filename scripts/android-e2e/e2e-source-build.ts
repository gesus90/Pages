import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  operatorEnvironment,
  runCommand,
  runSuccessfully,
} from "./e2e-command";

import type { E2eCommitFacts } from "./e2e-run-directory";

/** Where the migrations are; a database made from them must fit the commit. */
const MIGRATION_PATH = "backend/database/postgres/migrations";
const BUILD_MARKER = "build-complete.json";
/** The marker of a build made in the tree itself; `build/` is never committed. */
const TREE_BUILD_MARKER = path.join("build", "android-e2e-build.json");
const COMMIT_PATTERN = /^[0-9a-f]{40}$/u;
const REQUIRED_BUILD_FILES = [
  "build/server/index.js",
  "build/client/index.html",
  "server.mjs",
  "pages-ingress.mjs",
] as const;
const BUILD_MEMORY_OPTION = "--max-old-space-size=4096";

/** The commit the run starts from. */
export type ResolvedCommit = Pick<
  E2eCommitFacts,
  "sha" | "subject" | "isHead" | "isLauncherDirty"
>;

/** A build of one commit that is ready to start. */
export interface PreparedBuild {
  /** The checkout of the commit with `node_modules` and `build/`. */
  readonly directory: string;
  readonly origin: "built" | "cached";
}

/** What the caller knows about the tree the tool runs in. */
export interface TreeSource {
  /** The full commit the tree holds; `null` takes `HEAD` of a checkout. */
  readonly commit: string | null;
  /** The checkout an exported tree comes from; it names the subject. */
  readonly repository: string | null;
}

async function git(
  repositoryRoot: string,
  parameters: readonly string[],
): Promise<string> {
  const result = await runSuccessfully("git", parameters, {
    workingDirectory: repositoryRoot,
    environment: operatorEnvironment(),
  });
  return result.stdout.trim();
}

/**
 * Names the commit to run.
 * @param repositoryRoot - The checkout the command runs in.
 * @param revision - Commit, branch or tag; `null` takes `HEAD`.
 * @returns The full hash, its subject and whether it is `HEAD`.
 * @throws When the revision names no commit.
 */
export async function resolveCommit(
  repositoryRoot: string,
  revision: string | null,
): Promise<ResolvedCommit> {
  const sha = await git(repositoryRoot, [
    "rev-parse",
    "--verify",
    `${revision ?? "HEAD"}^{commit}`,
  ]);
  const head = await git(repositoryRoot, ["rev-parse", "HEAD"]);
  return {
    sha,
    subject: await git(repositoryRoot, ["log", "-1", "--format=%s", sha]),
    isHead: sha === head,
    isLauncherDirty:
      (await git(repositoryRoot, ["status", "--porcelain"])) !== "",
  };
}

/**
 * Refuses a commit whose database would differ from the one this tool seeds.
 * @param repositoryRoot - The checkout the command runs in.
 * @param sha - The commit.
 * @remarks
 * The test data is written with the code of the checkout that runs this tool,
 * on a database migrated from its files; the instance of another commit may
 * only start on that database when both chains are the same.
 * @throws When the migration files of the commit and of the checkout differ.
 */
export async function requireSameMigrations(
  repositoryRoot: string,
  sha: string,
): Promise<void> {
  const result = await runCommand(
    "git",
    ["diff", "--quiet", sha, "--", MIGRATION_PATH],
    { workingDirectory: repositoryRoot, environment: operatorEnvironment() },
  );
  if (result.exitCode === 1)
    throw new Error(
      `The migrations of ${sha} differ from this checkout; run the tool from that commit or from one with the same migrations.`,
    );
  if (result.exitCode !== 0)
    throw new Error(`git diff failed: ${result.stderr.trim()}`);
}

async function isCompleteBuild(
  build: { readonly marker: string; readonly source: string },
  sha: string,
): Promise<boolean> {
  try {
    const marker: unknown = JSON.parse(await readFile(build.marker, "utf8"));
    if (
      typeof marker !== "object" ||
      marker === null ||
      !("commit" in marker) ||
      marker.commit !== sha
    )
      return false;
    for (const file of REQUIRED_BUILD_FILES)
      await access(path.join(build.source, file));
    return true;
  } catch {
    // A missing or unreadable marker means the build is not complete.
    return false;
  }
}

async function buildTree(source: string, logFile: string): Promise<void> {
  await runSuccessfully(process.execPath, ["scripts/build.mjs"], {
    workingDirectory: source,
    environment: {
      ...operatorEnvironment(),
      NODE_ENV: "production",
      NODE_OPTIONS: BUILD_MEMORY_OPTION,
    },
    logFile,
  });
}

function buildMarker(sha: string): string {
  return `${JSON.stringify({ commit: sha, completedAt: new Date().toISOString(), node: process.version })}\n`;
}

async function buildCommit(
  repositoryRoot: string,
  sha: string,
  directory: string,
): Promise<void> {
  const source = path.join(directory, "source");
  const archive = path.join(directory, "source.tar");
  const logFile = path.join(directory, "build.log");
  const environment = operatorEnvironment();
  await mkdir(source, { recursive: true });
  await runSuccessfully(
    "git",
    ["archive", "--format=tar", `--output=${archive}`, sha],
    { workingDirectory: repositoryRoot, environment },
  );
  await runSuccessfully("tar", ["-xf", archive, "-C", source], {
    workingDirectory: directory,
    environment,
  });
  await rm(archive);
  await runSuccessfully(
    "corepack",
    ["pnpm", "install", "--frozen-lockfile", "--prefer-offline"],
    {
      workingDirectory: source,
      environment: { ...environment, CI: "true" },
      logFile,
    },
  );
  await buildTree(source, logFile);
}

/**
 * Makes sure a built checkout of the commit exists.
 * @param repositoryRoot - The checkout the command runs in.
 * @param buildRoot - The folder of the cached builds.
 * @param request - The commit and whether an existing build is thrown away first.
 * @returns The build: the cached one of an earlier run, or a new one.
 * @remarks
 * The checkout is `git archive` of the commit, so it holds exactly the
 * committed files; dependencies come from the frozen lockfile. A build counts
 * only with its marker, which is written last, so an interrupted build is
 * never taken for a finished one. The cache holds code, never data: every run
 * starts with a new database and a new data directory.
 */
export async function ensureBuild(
  repositoryRoot: string,
  buildRoot: string,
  request: { readonly sha: string; readonly isRebuild: boolean },
): Promise<PreparedBuild> {
  const { sha, isRebuild } = request;
  const directory = path.join(buildRoot, sha);
  const source = path.join(directory, "source");
  const marker = path.join(directory, BUILD_MARKER);
  if (!isRebuild && (await isCompleteBuild({ marker, source }, sha)))
    return { directory: source, origin: "cached" };
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await buildCommit(repositoryRoot, sha, directory);
  await writeFile(marker, buildMarker(sha));
  return { directory: source, origin: "built" };
}

async function exportedCommit(
  commit: string | null,
  repository: string | null,
): Promise<ResolvedCommit> {
  if (commit === null || !COMMIT_PATTERN.test(commit))
    throw new Error(
      "A tree without .git needs the full commit it was exported from in PICA_E2E_PAGES_COMMIT.",
    );
  const subject =
    repository === null
      ? ""
      : await git(repository, [
          "log",
          "-1",
          "--format=%s",
          `${commit}^{commit}`,
        ]);
  return { sha: commit, subject, isHead: true, isLauncherDirty: false };
}

/**
 * Names the commit of the tree the tool itself runs in.
 * @param treeRoot - The tree: a checkout, or an export of one commit.
 * @param source - The pinned commit and the checkout an export comes from.
 * @returns The commit; the instance runs this very tree, so it is `HEAD`.
 * @throws When the tree cannot be shown to hold the commit: a checkout must
 * be clean and at the pinned commit, and an export needs the full commit,
 * which must exist in the named checkout.
 * @remarks
 * The Pica Mobile runner exports the pinned commit with `git archive`, so its
 * tree has no `.git`; it names the commit and its checkout in the environment.
 */
export async function resolveTreeCommit(
  treeRoot: string,
  source: TreeSource,
): Promise<ResolvedCommit> {
  const isCheckout = await access(path.join(treeRoot, ".git")).then(
    () => true,
    () => false,
  );
  if (!isCheckout) return exportedCommit(source.commit, source.repository);
  const head = await git(treeRoot, ["rev-parse", "HEAD"]);
  if (source.commit !== null && source.commit !== head)
    throw new Error(
      `The checkout is at ${head}, not at the pinned commit ${source.commit}.`,
    );
  if ((await git(treeRoot, ["status", "--porcelain"])) !== "")
    throw new Error(
      "The checkout has uncommitted changes, so the instance would not run its commit; commit them or use `android-e2e run`.",
    );
  return {
    sha: head,
    subject: await git(treeRoot, ["log", "-1", "--format=%s", head]),
    isHead: true,
    isLauncherDirty: false,
  };
}

/**
 * Makes sure the tree the tool runs in is built.
 * @param treeRoot - The tree with its installed dependencies.
 * @param request - The commit of the tree and the file the build output goes to.
 * @returns The tree as build: built now or by an earlier start of the same commit.
 * @remarks
 * The marker in `build/` is written last and names the commit, so an
 * interrupted build or one of another commit is never taken for this one.
 * The Pica Mobile runner starts one instance per suite in the same tree, so
 * only the first start builds.
 */
export async function ensureTreeBuild(
  treeRoot: string,
  request: { readonly sha: string; readonly logFile: string },
): Promise<PreparedBuild> {
  const marker = path.join(treeRoot, TREE_BUILD_MARKER);
  if (await isCompleteBuild({ marker, source: treeRoot }, request.sha))
    return { directory: treeRoot, origin: "cached" };
  await buildTree(treeRoot, request.logFile);
  await writeFile(marker, buildMarker(request.sha));
  return { directory: treeRoot, origin: "built" };
}
