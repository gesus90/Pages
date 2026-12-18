import { randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { pagesTempDirectory } from "../../backend/config/PagesTempDirectory";

/** The steps of a run, in the order the owner process goes through them. */
export type E2ePhase =
  | "preparing"
  | "building"
  | "database"
  | "seeding"
  | "starting"
  | "ready"
  | "stopping"
  | "failed";

/** The three ports of an instance. */
export interface E2ePorts {
  /** The API, which serves the app and its routes. */
  readonly api: number;
  /** The Mobile gateway: WebSocket and, without the entrance, the file routes. */
  readonly mobile: number;
  /** The local entrance in front of the API, as in a deployment. */
  readonly ingress: number;
}

/** The commit an instance runs and how its build came about. */
export interface E2eCommitFacts {
  readonly sha: string;
  readonly subject: string;
  /** Whether the commit is the commit checked out in the starting repository. */
  readonly isHead: boolean;
  /** Whether the starting repository had uncommitted changes; the instance never sees them. */
  readonly isLauncherDirty: boolean;
  /** `built` by this run or `cached` from an earlier run of the same commit. */
  readonly buildOrigin: "built" | "cached";
  readonly buildDirectory: string;
}

/** A process the owner started. */
export interface E2eProcessFacts {
  readonly name: string;
  readonly pid: number;
}

/** What other commands may know about a run; never a password. */
export interface E2eRunState {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly phase: E2ePhase;
  readonly ownerPid: number;
  readonly startedAt: string;
  readonly readyAt: string | null;
  readonly failure: string | null;
  readonly listenAddress: string;
  readonly commit: E2eCommitFacts | null;
  readonly ports: E2ePorts | null;
  readonly processes: readonly E2eProcessFacts[];
  readonly reportDirectory: string;
}

/** A test account and the secret to sign in with. */
export interface E2eCredential {
  readonly username: string;
  readonly password: string;
  readonly displayName: string;
  readonly purpose: string;
}

/** Every path of one run; all of it lies below `directory`. */
export interface E2eRunPaths {
  readonly directory: string;
  readonly stateFile: string;
  readonly credentialsFile: string;
  /** `HOME` of every process of the instance, so no file reaches a real account. */
  readonly homeDirectory: string;
  readonly configFile: string;
  readonly dataDirectory: string;
  /**
   * The data directory as the configuration of the instance names it: the
   * directory itself, or the same directory reached through a short link to
   * its parent in the runtime directory of the account, when the run path is
   * too long for the unix sockets the plan runtime binds below it.
   */
  readonly instanceDataDirectory: string;
  readonly postgresRoot: string;
  readonly logDirectory: string;
  readonly temporaryDirectory: string;
  /** The steering files of the simulations, which the control endpoint writes. */
  readonly simulationDirectory: string;
}

const RUN_PREFIX = "run-";
/** Prefix of the short link to a data directory in the runtime directory. */
const DATA_LINK_PREFIX = "pages-e2e-";
const STATE_FILE = "state.json";
const CREDENTIALS_FILE = "credentials.json";
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;

/** The folders of the tool: runs, cached builds and reports. */
export interface E2eRoots {
  /** Holds one folder per run. */
  readonly runs: string;
  /** The cached builds, one folder per commit. */
  readonly builds: string;
  /** The default place of reports, one folder per run. */
  readonly reports: string;
}

/**
 * Names the folders of the tool.
 * @param workDirectory - The folder named on the command line, or `null`.
 * @returns The folders below it, or below `~/.pages/tmp/android-e2e`.
 */
export function e2eRoots(workDirectory: string | null): E2eRoots {
  const root =
    workDirectory === null
      ? pagesTempDirectory("android-e2e")
      : path.resolve(workDirectory);
  return {
    runs: path.join(root, "runs"),
    builds: path.join(root, "builds"),
    reports: path.join(root, "reports"),
  };
}

/** The longest unix socket path the plan runtime binds below the data directory. */
const LONGEST_SOCKET_PATH = ["runs-control", "engine.sock"];
/** A unix socket path may have at most 107 bytes; keep a margin. */
const SOCKET_PATH_LIMIT = 100;

/**
 * Lays out the paths of a run below its directory.
 * @param directory - The run directory.
 * @returns Every path of the run.
 */
export function e2eRunPaths(directory: string): E2eRunPaths {
  const homeDirectory = path.join(directory, "home");
  const dataDirectory = path.join(homeDirectory, ".pages", "data");
  return {
    directory,
    stateFile: path.join(directory, STATE_FILE),
    credentialsFile: path.join(directory, CREDENTIALS_FILE),
    homeDirectory,
    configFile: path.join(homeDirectory, ".pages", "config.toml"),
    dataDirectory,
    instanceDataDirectory: dataDirectory,
    postgresRoot: path.join(directory, "postgres"),
    logDirectory: path.join(directory, "logs"),
    temporaryDirectory: path.join(directory, "tmp"),
    simulationDirectory: path.join(directory, "simulation"),
  };
}

function socketPathLength(dataDirectory: string): number {
  return Buffer.byteLength(path.join(dataDirectory, ...LONGEST_SOCKET_PATH));
}

/**
 * The private runtime directory of the account, where Pages binds its own
 * local sockets as well: `$XDG_RUNTIME_DIR`, or `/run/user/<uid>`.
 * @returns The directory, or `null` when none is private to this account.
 */
async function runtimeDirectory(): Promise<string | null> {
  const uid = process.getuid?.();
  if (uid === undefined) return null;
  const candidates = [process.env.XDG_RUNTIME_DIR, `/run/user/${String(uid)}`];
  for (const candidate of candidates) {
    if (candidate === undefined || !path.isAbsolute(candidate)) continue;
    const info = await lstat(candidate).catch(() => null);
    const isPrivate =
      info?.isDirectory() === true &&
      info.uid === uid &&
      (info.mode & 0o077) === 0;
    if (isPrivate) return candidate;
  }
  return null;
}

/** The data directory below the short link to its parent. */
function linkedDataDirectory(link: string, paths: E2eRunPaths): string {
  return path.join(link, path.basename(paths.dataDirectory));
}

function dataLinkName(directory: string): string {
  return `${DATA_LINK_PREFIX}${path.basename(directory).slice(RUN_PREFIX.length)}`;
}

/**
 * Names the data directory for the configuration of the instance.
 * @param paths - The run, whose data directory exists already.
 * @returns The data directory, or the same directory below a new short link
 * to its parent when the sockets of the plan runtime would not fit below the
 * data directory itself.
 * @remarks
 * The link names the parent, not the data directory: Pages opens its data
 * directory without following a link, so the last part of the path stays a
 * real directory.
 * @throws When the path is too long and the account has no private runtime
 * directory for the link; nothing is linked then.
 */
async function instanceDataDirectory(paths: E2eRunPaths): Promise<string> {
  if (socketPathLength(paths.dataDirectory) <= SOCKET_PATH_LIMIT)
    return paths.dataDirectory;
  const runtime = await runtimeDirectory();
  const link =
    runtime === null ? null : path.join(runtime, dataLinkName(paths.directory));
  if (
    link === null ||
    socketPathLength(linkedDataDirectory(link, paths)) > SOCKET_PATH_LIMIT
  )
    throw new Error(
      `The run path is too long for the unix sockets of the instance (${String(socketPathLength(paths.dataDirectory))} bytes, at most ${String(SOCKET_PATH_LIMIT)}) and the account has no private runtime directory for a short link; give a shorter work directory.`,
    );
  await symlink(path.dirname(paths.dataDirectory), link, "dir");
  return linkedDataDirectory(link, paths);
}

/**
 * Creates the private directories of a new run.
 * @param roots - The folders of the tool.
 * @param runId - Identifier of the run.
 * @returns The paths of the run; a run deep enough that the plan runtime
 * could not bind its unix sockets below the data directory names a short
 * link to it in the runtime directory of the account instead.
 * @throws When such a run has no runtime directory for the link; nothing is
 * left behind then.
 */
export async function createRunDirectory(
  roots: E2eRoots,
  runId: string,
): Promise<E2eRunPaths> {
  const paths = e2eRunPaths(path.join(roots.runs, `${RUN_PREFIX}${runId}`));
  for (const directory of [
    paths.directory,
    paths.postgresRoot,
    paths.logDirectory,
    paths.temporaryDirectory,
    paths.simulationDirectory,
    path.dirname(paths.configFile),
    paths.dataDirectory,
  ])
    await mkdir(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  try {
    return {
      ...paths,
      instanceDataDirectory: await instanceDataDirectory(paths),
    };
  } catch (error: unknown) {
    await rm(paths.directory, { recursive: true, force: true });
    throw error;
  }
}

/** A new identifier: the time and a random part, so runs sort by start. */
export function newRunId(now: Date = new Date()): string {
  const stamp = now.toISOString().replaceAll(/[-:]/gu, "").slice(2, 15);
  return `${stamp.toLowerCase()}-${randomBytes(2).toString("hex")}`;
}

async function writePrivateFile(file: string, text: string): Promise<void> {
  const pending = `${file}.${String(process.pid)}.tmp`;
  await writeFile(pending, text, { mode: PRIVATE_FILE_MODE });
  await rename(pending, file);
}

/**
 * Stores the state of a run; readers never see a half-written file.
 * @param paths - The run.
 * @param state - The state.
 */
export async function writeRunState(
  paths: E2eRunPaths,
  state: E2eRunState,
): Promise<void> {
  await writePrivateFile(
    paths.stateFile,
    `${JSON.stringify(state, null, 2)}\n`,
  );
}

/**
 * Reads the state of a run.
 * @param paths - The run.
 * @returns The state.
 * @throws When the run has no readable state.
 */
export async function readRunState(paths: E2eRunPaths): Promise<E2eRunState> {
  const parsed: unknown = JSON.parse(await readFile(paths.stateFile, "utf8"));
  if (!isRunState(parsed))
    throw new Error(`The state of ${paths.directory} is not a run state.`);
  return parsed;
}

function isRunState(value: unknown): value is E2eRunState {
  return (
    typeof value === "object" &&
    value !== null &&
    "schemaVersion" in value &&
    value.schemaVersion === 1 &&
    "runId" in value &&
    typeof value.runId === "string" &&
    "ownerPid" in value &&
    typeof value.ownerPid === "number"
  );
}

/**
 * Stores the accounts of a run, readable by its owner only.
 * @param paths - The run.
 * @param credentials - The accounts.
 */
export async function writeCredentials(
  paths: E2eRunPaths,
  credentials: readonly E2eCredential[],
): Promise<void> {
  await writePrivateFile(
    paths.credentialsFile,
    `${JSON.stringify({ accounts: credentials }, null, 2)}\n`,
  );
}

/**
 * Reads the accounts of a run.
 * @param paths - The run.
 * @returns The accounts.
 */
export async function readCredentials(
  paths: E2eRunPaths,
): Promise<readonly E2eCredential[]> {
  const parsed: unknown = JSON.parse(
    await readFile(paths.credentialsFile, "utf8"),
  );
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("accounts" in parsed) ||
    !Array.isArray(parsed.accounts)
  )
    throw new Error("The credentials file is not valid.");
  return parsed.accounts.filter(isCredential);
}

function isCredential(value: unknown): value is E2eCredential {
  return (
    typeof value === "object" &&
    value !== null &&
    "username" in value &&
    typeof value.username === "string" &&
    "password" in value &&
    typeof value.password === "string"
  );
}

/**
 * Lists the runs below the root, oldest first.
 * @param roots - The folders of the tool.
 * @returns The directories of every run.
 */
export async function listRunDirectories(
  roots: E2eRoots,
): Promise<readonly string[]> {
  const entries = await readdir(roots.runs).catch(() => []);
  return entries
    .filter((name) => name.startsWith(RUN_PREFIX))
    .sort()
    .map((name) => path.join(roots.runs, name));
}

/**
 * Finds the run a command talks to.
 * @param roots - The folders of the tool.
 * @param given - The directory of the command line, or `null`.
 * @returns The paths of that run, or of the only run there is.
 * @throws When none or several runs exist and none was named.
 */
export async function resolveRunPaths(
  roots: E2eRoots,
  given: string | null,
): Promise<E2eRunPaths> {
  if (given !== null) return e2eRunPaths(path.resolve(given));
  const runs = await listRunDirectories(roots);
  const [only] = runs;
  if (only === undefined || runs.length > 1)
    throw new Error(
      `Name the run with --run-directory; ${String(runs.length)} runs exist.`,
    );
  return e2eRunPaths(only);
}

/**
 * Removes a run directory with everything in it.
 * @param paths - The run.
 */
export async function removeRunDirectory(paths: E2eRunPaths): Promise<void> {
  const runtime = await runtimeDirectory();
  if (runtime !== null) {
    const link = path.join(runtime, dataLinkName(paths.directory));
    const target = await readlink(link).catch(() => null);
    if (target === path.dirname(paths.dataDirectory))
      await rm(link, { force: true });
  }
  await rm(paths.directory, { recursive: true, force: true });
}
