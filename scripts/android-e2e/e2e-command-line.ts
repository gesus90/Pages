import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  commandCleanup,
  commandCredentials,
  commandReady,
  commandReport,
  commandStop,
  EXIT,
} from "./e2e-commands";
import { runMobileInstance } from "./e2e-instance-contract";
import { E2E_USAGE, E2eUsageError, parseE2eOptions } from "./e2e-options";
import { E2eRun } from "./e2e-run";

import type { E2eOptions } from "./e2e-options";

const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/** Runs one instance until a signal or the end of one of its processes. */
async function runInstance(options: E2eOptions): Promise<number> {
  const input = { options, repositoryRoot: REPOSITORY_ROOT };
  const run = await E2eRun.create(input);
  let isInterrupted = false;
  const requestStop = (): void => {
    isInterrupted = true;
    run.interrupt();
  };
  process.once("SIGINT", requestStop);
  process.once("SIGTERM", requestStop);
  try {
    await run.start(input);
  } catch (error: unknown) {
    console.error(
      `[android-e2e] Start failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
    return isInterrupted ? EXIT.interrupted : EXIT.setup;
  }
  announce(run);
  const ended = run.whenInstanceEnds().then((name) => {
    if (!run.isStopping)
      console.error(`[android-e2e] The ${name} process ended on its own.`);
  });
  await Promise.race([ended, stopSignal(isInterrupted)]);
  return run.stop();
}

function stopSignal(isAlreadyRequested: boolean): Promise<void> {
  return new Promise((resolve) => {
    if (isAlreadyRequested) resolve();
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });
}

function announce(run: E2eRun): void {
  const state = run.currentState;
  const endpoints = run.readyEndpoints;
  console.info(
    `E2E_READY ${JSON.stringify({
      runId: state.runId,
      runDirectory: run.runPaths.directory,
      reportDirectory: run.reportPath,
      commit: state.commit?.sha ?? null,
      commitSubject: state.commit?.subject ?? null,
      endpoints,
      accounts: run.accounts.map((account) => account.username),
    })}`,
  );
}

/**
 * Runs the command named on the command line.
 * @param argumentList - Arguments after the script name.
 * @returns The exit code of the process.
 */
export async function runAndroidE2eCommand(
  argumentList: readonly string[],
): Promise<number> {
  let options: E2eOptions;
  try {
    options = parseE2eOptions(argumentList);
  } catch (error: unknown) {
    if (!(error instanceof E2eUsageError)) throw error;
    console.error(`${error.message}\n\n${E2E_USAGE}`);
    return EXIT.usage;
  }
  try {
    switch (options.command) {
      case "run":
        return await runInstance(options);
      case "instance":
        return await runMobileInstance(REPOSITORY_ROOT);
      case "ready":
        return await commandReady(options);
      case "credentials":
        return await commandCredentials(options);
      case "report":
        return await commandReport(options);
      case "stop":
        return await commandStop(options);
      case "cleanup":
        return await commandCleanup(options);
    }
  } catch (error: unknown) {
    console.error(
      `[android-e2e] ${error instanceof Error ? error.message : "The command failed."}`,
    );
    return EXIT.setup;
  }
}
