import { readFile } from "node:fs/promises";

import { hasInactiveRecordedUnit } from "@/backend/agents/cli/CliWorkerUnit";
import { logCaughtError } from "@/backend/logging/Logger";
import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";

import type { ForcedReleaseHostState } from "@/definition/AgentPlanForcedRelease";

/** The launch identity a runner journal keeps for a job. */
export interface RunnerJobLaunch {
  readonly processId: number;
  readonly identity: string;
}

/** What this server sees of a job's process and scope; reading signals nothing. */
export interface RunnerJobHostState {
  readonly process: ForcedReleaseHostState;
  readonly scope: ForcedReleaseHostState;
}

const NOT_CHECKED: RunnerJobHostState = {
  process: "not_checked",
  scope: "not_checked",
};
const JOB_IDENTIFIER = /^[a-f0-9-]{36}$/u;

/** The identity of a live process, bound to its start time like the runner binds it; `null` when it ended. */
async function processIdentity(processId: number): Promise<string | null> {
  try {
    const contents = await readFile(`/proc/${String(processId)}/stat`, "utf8");
    const fields = contents.slice(contents.lastIndexOf(")") + 2).split(" ");
    if (fields[0] === "Z" || fields[0] === "X") return null;
    const boot = (
      await readFile("/proc/sys/kernel/random/boot_id", "utf8")
    ).trim();
    return `${boot}:${fields[19] ?? ""}`;
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ESRCH")
    )
      return null;
    throw error;
  }
}

async function readProcess(
  launch: RunnerJobLaunch | undefined,
): Promise<ForcedReleaseHostState> {
  if (!launch) return "not_checked";
  try {
    const identity = await processIdentity(launch.processId);
    // Another start time on the same number is a reused process identifier.
    return identity === launch.identity ? "alive" : "ended";
  } catch (error: unknown) {
    logCaughtError("AgentPlanRunnerHostProbe", error);
    return "not_checked";
  }
}

/**
 * The scope a job's processes run in: a container job of the runner gets the
 * first name, a native job or a local script the second.
 */
function scopeUnits(jobId: string): readonly string[] {
  return [`pages-runner-job-${jobId}.scope`, `pages-runner-${jobId}.scope`];
}

async function readScope(jobId: string): Promise<ForcedReleaseHostState> {
  const results = await Promise.allSettled(
    scopeUnits(jobId).map((unit) => hasInactiveRecordedUnit(unit)),
  );
  // One live scope proves a live job, even when the other could not be read.
  if (results.some((result) => result.status === "fulfilled" && !result.value))
    return "alive";
  const failure = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (!failure) return "ended";
  logCaughtError("AgentPlanRunnerHostProbe", failure.reason);
  return "not_checked";
}

/**
 * Reads the process and the scope of a runner job on this host without signalling either.
 * @param connectionId - The runner connection the job ran on.
 * @param jobId - The job, or `null` when no claim names one.
 * @param launch - The process identity the runner journal recorded for the job.
 * @returns `not_checked` for both for a job of a remote runner or an unreadable service manager.
 * @remarks
 * Only the runner on the Pages server shares this host. A failed probe never
 * counts as proof that the job ended, nor as proof that it lives.
 */
export async function probeRunnerJobHost(
  connectionId: string,
  jobId: string | null,
  launch: RunnerJobLaunch | undefined,
): Promise<RunnerJobHostState> {
  if (connectionId !== LOCAL_RUNNER_CONNECTION_ID) return NOT_CHECKED;
  const [processState, scopeState] = await Promise.all([
    readProcess(launch),
    jobId !== null && JOB_IDENTIFIER.test(jobId)
      ? readScope(jobId)
      : Promise.resolve<ForcedReleaseHostState>("not_checked"),
  ]);
  return { process: processState, scope: scopeState };
}
