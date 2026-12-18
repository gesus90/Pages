import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { EXIT } from "./e2e-commands";
import { E2eControlServer } from "./e2e-control";
import { E2eRun } from "./e2e-run";
import { ensureTreeBuild, resolveTreeCommit } from "./e2e-source-build";
import { E2E_ACCOUNTS, E2E_DATASET } from "./seed/e2e-fixtures";

import type { E2eOptions } from "./e2e-options";
import type { E2eStartInput, PreparedSource } from "./e2e-run";
import type { E2eCredential, E2eRunPaths } from "./e2e-run-directory";
import type { E2eAccountKey } from "./seed/e2e-fixtures";

/** Name of the start contract of the Pica Mobile runner. */
const CONTRACT = "e2e-instance.v1";
const DESCRIPTOR_SCHEMA = 1;
const STOP_POLL_MS = 500;
const LOOPBACK = "127.0.0.1";

/** What the Pica Mobile runner hands over in the environment. */
interface MobileContract {
  /** `PICA_E2E_DESCRIPTOR`: written last, when the instance is ready. */
  readonly descriptorFile: string;
  /** `PICA_E2E_STOP_FILE`: its appearance asks the instance to stop. */
  readonly stopFile: string | null;
  /** `PICA_E2E_ROOT`: the private folder for everything the run creates. */
  readonly root: string | null;
  /** `PICA_E2E_PAGES_COMMIT`: the full commit of the tree. */
  readonly commit: string | null;
  /** `PICA_E2E_PAGES_REPO`: the checkout the tree was exported from. */
  readonly repository: string | null;
  /** `PICA_E2E_SUITE`: the suite the instance is started for. */
  readonly suite: string | null;
}

/** Sign-in of one account of the descriptor. */
interface DescriptorAccount {
  readonly username: string;
  readonly password: string;
}

/** The descriptor `e2e-instance.v1` the runner reads when the instance is ready. */
interface InstanceDescriptor {
  readonly schema: number;
  readonly contract: string;
  readonly ready: true;
  readonly pagesCommit: string;
  readonly dataset: { readonly name: string; readonly version: number };
  readonly suite: string | null;
  readonly lifecycle: "stop-file";
  readonly mobile: { readonly host: string; readonly port: number };
  readonly ingress: { readonly port: number };
  readonly accounts: Readonly<Record<E2eAccountKey, DescriptorAccount>>;
  readonly control: { readonly url: string; readonly token: string };
  readonly report: string;
}

/** Raised for an environment that does not fulfil the start contract. */
class ContractError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ContractError";
  }
}

function optionalPath(value: string | undefined): string | null {
  return value === undefined || value.trim() === ""
    ? null
    : path.resolve(value);
}

function optionalText(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value.trim();
}

function readContract(environment: NodeJS.ProcessEnv): MobileContract {
  const descriptorFile = optionalPath(environment.PICA_E2E_DESCRIPTOR);
  if (descriptorFile === null)
    throw new ContractError(
      "PICA_E2E_DESCRIPTOR names no file for the descriptor.",
    );
  const dataset = optionalText(environment.PICA_E2E_DATASET);
  if (dataset !== null && dataset !== E2E_DATASET.name)
    throw new ContractError(
      `The instance seeds the dataset ${E2E_DATASET.name} only, not ${dataset}.`,
    );
  return {
    descriptorFile,
    stopFile: optionalPath(environment.PICA_E2E_STOP_FILE),
    root: optionalPath(environment.PICA_E2E_ROOT),
    commit: optionalText(environment.PICA_E2E_PAGES_COMMIT),
    repository: optionalPath(environment.PICA_E2E_PAGES_REPO),
    suite: optionalText(environment.PICA_E2E_SUITE),
  };
}

function contractOptions(contract: MobileContract): E2eOptions {
  return {
    command: "instance",
    commit: contract.commit,
    listenAddress: LOOPBACK,
    outputDirectory:
      contract.root === null ? null : path.join(contract.root, "report"),
    runDirectory: null,
    workDirectory: contract.root,
    logLevel: null,
    suite: contract.suite,
    isRebuild: false,
    isForced: false,
  };
}

function treeSource(
  repositoryRoot: string,
  contract: MobileContract,
): (paths: E2eRunPaths) => Promise<PreparedSource> {
  return async (paths) => {
    const commit = await resolveTreeCommit(repositoryRoot, {
      commit: contract.commit,
      repository: contract.repository,
    });
    const build = await ensureTreeBuild(repositoryRoot, {
      sha: commit.sha,
      logFile: path.join(paths.logDirectory, "build.log"),
    });
    return { commit, build };
  };
}

function descriptorAccount(
  credentials: readonly E2eCredential[],
  key: E2eAccountKey,
): DescriptorAccount {
  const { username } = E2E_ACCOUNTS[key];
  const credential = credentials.find((entry) => entry.username === username);
  if (credential === undefined)
    throw new Error(`The run has no password for ${username}.`);
  return { username, password: credential.password };
}

function describeInstance(
  run: E2eRun,
  control: E2eControlServer,
  suite: string | null,
): InstanceDescriptor {
  const { commit, ports } = run.currentState;
  if (commit === null || ports === null)
    throw new Error("The instance is not ready.");
  return {
    schema: DESCRIPTOR_SCHEMA,
    contract: CONTRACT,
    ready: true,
    pagesCommit: commit.sha,
    dataset: { name: E2E_DATASET.name, version: E2E_DATASET.version },
    suite,
    lifecycle: "stop-file",
    mobile: { host: LOOPBACK, port: ports.mobile },
    ingress: { port: ports.ingress },
    accounts: {
      admin: descriptorAccount(run.accounts, "admin"),
      userA: descriptorAccount(run.accounts, "userA"),
      userB: descriptorAccount(run.accounts, "userB"),
      userChange: descriptorAccount(run.accounts, "userChange"),
    },
    control: { url: control.url, token: control.token },
    report: run.reportPath,
  };
}

async function writeDescriptor(
  file: string,
  descriptor: InstanceDescriptor,
): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const pending = `${file}.${String(process.pid)}.tmp`;
  await writeFile(pending, `${JSON.stringify(descriptor, null, 2)}\n`, {
    mode: 0o600,
  });
  // The runner reads the file as soon as it exists, so it appears complete.
  await rename(pending, file);
}

/** Watches for the stop file; without one the watch never fires. */
function watchStopFile(stopFile: string | null): {
  readonly appeared: Promise<string>;
  cancel(): void;
} {
  if (stopFile === null)
    return { appeared: new Promise(() => undefined), cancel: () => undefined };
  let reportAppearance: (reason: string) => void = () => undefined;
  const appeared = new Promise<string>((resolve) => {
    reportAppearance = resolve;
  });
  const timer = setInterval(() => {
    if (existsSync(stopFile)) reportAppearance("the stop file appeared");
  }, STOP_POLL_MS);
  return { appeared, cancel: () => clearInterval(timer) };
}

/** Resolves when the stop file appears, a stop signal arrives or the instance ends. */
async function stopRequest(
  run: E2eRun,
  stopFile: string | null,
  signalled: Promise<string>,
): Promise<string> {
  const watch = watchStopFile(stopFile);
  const ended = run
    .whenInstanceEnds()
    .then((name) => `the ${name} process ended on its own`);
  try {
    return await Promise.race([watch.appeared, signalled, ended]);
  } finally {
    watch.cancel();
  }
}

async function serveUntilStopped(
  run: E2eRun,
  contract: MobileContract,
  signalled: Promise<string>,
): Promise<number> {
  let control: E2eControlServer | null = null;
  let isHandedOver = false;
  try {
    control = await E2eControlServer.start(run);
    await writeDescriptor(
      contract.descriptorFile,
      describeInstance(run, control, contract.suite),
    );
    isHandedOver = true;
    console.info(
      `E2E_READY ${JSON.stringify({ contract: CONTRACT, runId: run.currentState.runId, commit: run.currentState.commit?.sha ?? null, suite: contract.suite, report: run.reportPath })}`,
    );
    const reason = await stopRequest(run, contract.stopFile, signalled);
    console.info(`[android-e2e] Stopping: ${reason}.`);
  } catch (error: unknown) {
    console.error(
      `[android-e2e] The instance could not be handed over: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  } finally {
    await control?.close();
    await rm(contract.descriptorFile, { force: true });
  }
  const code = await run.stop();
  return isHandedOver ? code : EXIT.setup;
}

/**
 * Runs the instance for the Pica Mobile runner, `pnpm run test:e2e:instance`.
 * @param repositoryRoot - The tree the tool runs in; it is the code of the instance.
 * @param environment - The environment with the `PICA_E2E_*` variables.
 * @returns `0` when the instance ran and was removed cleanly, `2` when the
 * start, the hand-over or the cleanup failed, `3` when a signal ended the
 * start and `64` when the environment does not fulfil the contract.
 * @remarks
 * Everything the run creates lies below `PICA_E2E_ROOT`; only the short link
 * to the data directory lies in the runtime directory of the account, and no
 * file reaches `~/.pages`. The descriptor holds the passwords and the control
 * token, is private to the account and is removed when the instance stops.
 */
export async function runMobileInstance(
  repositoryRoot: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let contract: MobileContract;
  try {
    contract = readContract(environment);
  } catch (error: unknown) {
    if (!(error instanceof ContractError)) throw error;
    console.error(`[android-e2e] ${error.message}`);
    return EXIT.usage;
  }
  const input: E2eStartInput = {
    options: contractOptions(contract),
    repositoryRoot,
    prepareSource: treeSource(repositoryRoot, contract),
  };
  const run = await E2eRun.create(input);
  let isSignalled = false;
  let reportSignal: (reason: string) => void = () => undefined;
  const signalled = new Promise<string>((resolve) => {
    reportSignal = resolve;
  });
  // One handler for the whole life of the process: a signal never ends it
  // before the processes, the database and the run directory are removed.
  const onSignal = (signal: NodeJS.Signals): void => {
    isSignalled = true;
    run.interrupt();
    reportSignal(`${signal} arrived`);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    await run.start(input);
  } catch (error: unknown) {
    console.error(
      `[android-e2e] Start failed: ${error instanceof Error ? error.message : "unknown error"}; report: ${run.reportPath}`,
    );
    return isSignalled ? EXIT.interrupted : EXIT.setup;
  }
  return serveUntilStopped(run, contract, signalled);
}
