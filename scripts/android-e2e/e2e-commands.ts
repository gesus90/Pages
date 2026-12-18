import { readFile } from "node:fs/promises";

import { processesNaming } from "../postgres-restore-check/postgres-programs";

import { e2eEndpoints, PROVIDER_SIMULATION } from "./e2e-instance-config";
import { probeInstance } from "./e2e-mobile-probe";
import {
  registerRunSecrets,
  reportBase,
  writeCleanedLogs,
  writeReportFiles,
} from "./e2e-report";
import {
  e2eRoots,
  e2eRunPaths,
  listRunDirectories,
  readCredentials,
  readRunState,
  removeRunDirectory,
  resolveRunPaths,
} from "./e2e-run-directory";

import type { E2eOptions } from "./e2e-options";
import type { E2eReport } from "./e2e-report";
import type { E2eRunPaths, E2eRunState } from "./e2e-run-directory";

const STOP_WAIT_MS = 180_000;
const POLL_MS = 500;
const KILL_GRACE_MS = 5_000;

/** Exit codes shared by every command. */
export const EXIT = {
  ok: 0,
  failed: 1,
  setup: 2,
  interrupted: 3,
  usage: 64,
} as const;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // Signal 0 only asks whether the process exists; an error means it does not.
    return false;
  }
}

async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function openRun(
  options: E2eOptions,
): Promise<{ paths: E2eRunPaths; state: E2eRunState }> {
  const paths = await resolveRunPaths(
    e2eRoots(options.workDirectory),
    options.runDirectory,
  );
  return { paths, state: await readRunState(paths) };
}

function describeSteps(
  steps: readonly { name: string; isOk: boolean; detail: string }[],
): string[] {
  return steps.map(
    (step) => `${step.isOk ? "ok    " : "FAILED"} ${step.name}: ${step.detail}`,
  );
}

/**
 * Checks a running instance from the outside.
 * @param options - The command line.
 * @returns `0` when the instance is ready and every check passed, `1` otherwise.
 */
export async function commandReady(options: E2eOptions): Promise<number> {
  const { paths, state } = await openRun(options);
  if (
    state.phase !== "ready" ||
    state.ports === null ||
    !isAlive(state.ownerPid)
  ) {
    console.error(
      `[android-e2e] Run ${state.runId} is not ready (phase ${state.phase}, owner ${isAlive(state.ownerPid) ? "alive" : "gone"}).`,
    );
    return EXIT.failed;
  }
  const credentials = await readCredentials(paths);
  registerRunSecrets(credentials.map((entry) => entry.password));
  const steps = await probeInstance(
    e2eEndpoints(state.listenAddress, state.ports),
    credentials,
    { isCurrentCommit: state.commit?.isHead ?? false },
  );
  for (const line of describeSteps(steps)) console.info(line);
  return steps.every((step) => step.isOk) ? EXIT.ok : EXIT.failed;
}

/**
 * Prints the accounts of a run, with their passwords.
 * @param options - The command line.
 * @returns `0`.
 * @remarks
 * This is the one place where passwords leave the private run directory:
 * the operator asked for them, and they go to standard output only.
 */
export async function commandCredentials(options: E2eOptions): Promise<number> {
  const { paths } = await openRun(options);
  process.stdout.write(
    `${JSON.stringify({ accounts: await readCredentials(paths) }, null, 2)}\n`,
  );
  return EXIT.ok;
}

/**
 * Writes a report of a running instance without stopping it.
 * @param options - The command line.
 * @returns `0` when every check passed, `1` otherwise.
 */
export async function commandReport(options: E2eOptions): Promise<number> {
  const { paths, state } = await openRun(options);
  if (state.ports === null || !isAlive(state.ownerPid)) {
    console.error("[android-e2e] The run has no live instance to report on.");
    return EXIT.failed;
  }
  const credentials = await readCredentials(paths);
  registerRunSecrets(credentials.map((entry) => entry.password));
  const endpoints = e2eEndpoints(state.listenAddress, state.ports);
  const probe = await probeInstance(endpoints, credentials, {
    isCurrentCommit: state.commit?.isHead ?? false,
  });
  const reportDirectory = options.outputDirectory ?? state.reportDirectory;
  const report: E2eReport = {
    ...reportBase(state),
    generatedAt: new Date().toISOString(),
    stoppedAt: null,
    postgres: null,
    endpoints,
    accounts: credentials.map(({ username, displayName, purpose }) => ({
      username,
      displayName,
      purpose,
    })),
    simulation: PROVIDER_SIMULATION,
    seed: {},
    probe,
    logs: await writeCleanedLogs(paths, reportDirectory),
    cleanup: null,
  };
  await writeReportFiles(reportDirectory, report);
  console.info(`[android-e2e] Report written to ${reportDirectory}.`);
  return probe.every((step) => step.isOk) ? EXIT.ok : EXIT.failed;
}

/**
 * Asks the owner of a run to stop and waits until it has cleaned up.
 * @param options - The command line.
 * @returns `0` when the run ended cleanly, `2` when it did not end or left problems.
 */
export async function commandStop(options: E2eOptions): Promise<number> {
  const { state } = await openRun(options);
  if (!isAlive(state.ownerPid)) {
    console.error(
      "[android-e2e] The owner of the run is gone; use `cleanup` to remove what it left.",
    );
    return EXIT.setup;
  }
  process.kill(state.ownerPid, "SIGTERM");
  const deadline = Date.now() + STOP_WAIT_MS;
  while (isAlive(state.ownerPid) && Date.now() < deadline) await sleep(POLL_MS);
  if (isAlive(state.ownerPid)) {
    console.error("[android-e2e] The owner did not finish in time.");
    return EXIT.setup;
  }
  return reportOutcome(state.reportDirectory);
}

async function reportOutcome(reportDirectory: string): Promise<number> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(`${reportDirectory}/report.json`, "utf8"),
    );
    const problems =
      typeof parsed === "object" && parsed !== null && "cleanup" in parsed
        ? Reflect.get(Reflect.get(parsed, "cleanup") ?? {}, "problems")
        : undefined;
    console.info(`[android-e2e] Report: ${reportDirectory}/report.md`);
    return Array.isArray(problems) && problems.length === 0
      ? EXIT.ok
      : EXIT.setup;
  } catch {
    console.error(`[android-e2e] No report found in ${reportDirectory}.`);
    return EXIT.setup;
  }
}

async function endProcesses(directory: string): Promise<number> {
  let remaining = await processesNaming(directory);
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    if (remaining.length === 0) break;
    for (const pid of remaining) process.kill(pid, signal);
    await sleep(KILL_GRACE_MS);
    remaining = await processesNaming(directory);
  }
  return remaining.length;
}

async function cleanRun(
  directory: string,
  isForced: boolean,
): Promise<string | null> {
  const paths = e2eRunPaths(directory);
  const state = await readRunState(paths).catch(() => null);
  if (state !== null && isAlive(state.ownerPid) && !isForced)
    return `${directory}: the owner (${String(state.ownerPid)}) still lives; use --force.`;
  const left = await endProcesses(directory);
  if (left > 0)
    return `${directory}: ${String(left)} processes could not be ended.`;
  await removeRunDirectory(paths);
  return null;
}

/**
 * Removes what a run left behind after its owner was killed.
 * @param options - The command line.
 * @returns `0` when every run directory was removed, `2` otherwise.
 * @remarks
 * Ends every process that names the run directory, then removes it. A run
 * whose owner still lives is skipped unless `--force` is given.
 */
export async function commandCleanup(options: E2eOptions): Promise<number> {
  const directories =
    options.runDirectory === null
      ? await listRunDirectories(e2eRoots(options.workDirectory))
      : [options.runDirectory];
  let problems = 0;
  for (const directory of directories) {
    const problem = await cleanRun(directory, options.isForced);
    if (problem !== null) {
      console.error(`[android-e2e] ${problem}`);
      problems += 1;
    }
  }
  console.info(
    `[android-e2e] Cleanup finished: ${String(directories.length - problems)} of ${String(directories.length)} run directories removed.`,
  );
  return problems === 0 ? EXIT.ok : EXIT.setup;
}
