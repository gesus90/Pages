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
  directory: string,
  sha: string,
): Promise<boolean> {
  try {
    const marker: unknown = JSON.parse(
      await readFile(path.join(directory, BUILD_MARKER), "utf8"),
    );
    if (
      typeof marker !== "object" ||
      marker === null ||
      !("commit" in marker) ||
      marker.commit !== sha
    )
      return false;
    for (const file of REQUIRED_BUILD_FILES)
      await access(path.join(directory, "source", file));
    return true;
  } catch {
    // A missing or unreadable marker means the build is not complete.
    return false;
  }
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
  await runSuccessfully(process.execPath, ["scripts/build.mjs"], {
    workingDirectory: source,
    environment: {
      ...environment,
      NODE_ENV: "production",
      NODE_OPTIONS: BUILD_MEMORY_OPTION,
    },
    logFile,
  });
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
  if (!isRebuild && (await isCompleteBuild(directory, sha)))
    return { directory: path.join(directory, "source"), origin: "cached" };
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await buildCommit(repositoryRoot, sha, directory);
  await writeFile(
    path.join(directory, BUILD_MARKER),
    `${JSON.stringify({ commit: sha, completedAt: new Date().toISOString(), node: process.version })}\n`,
  );
  return { directory: path.join(directory, "source"), origin: "built" };
}
