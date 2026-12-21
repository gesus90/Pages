import { SUPPORTED_RUNNER_RELEASES } from "@/definition/RunnerMaintenance";
import { AgentError } from "@/backend/error/AgentErrors";
import { isStableVersionAtLeast } from "@/definition/AgentToolVersion";

import type { RunnerExecution } from "@/definition/RunnerExecution";

/**
 * The oldest runner whose Antigravity worker leaves the Pages tools on demand.
 * @remarks
 * Earlier workers send `eagerMcpServers` in `session/new`. `agy acp` then
 * declares every Pages tool and drops each one beyond its customization
 * budget for the whole session, the largest first, among them
 * `update_step_progress` and `report_step_result`.
 */
const ANTIGRAVITY_RUNNER_MINIMUM = "1.25.5";

/** Requires the live runner capabilities that the requested execution uses. */
export function requireRunnerOutputExecutor(input: {
  readonly execution: RunnerExecution | undefined;
  readonly executionLeaseVersion: 1 | undefined;
  readonly isOnline: boolean;
  readonly hasCommunication: boolean;
  readonly hasExactPayload: boolean;
  readonly hasOutputJournal: boolean;
  readonly hasLiveHistory: boolean;
  readonly runnerVersion?: string;
}): void {
  const { execution } = input;
  if (!SUPPORTED_RUNNER_RELEASES.includes(input.runnerVersion ?? ""))
    throw new AgentError("plan_runner_update_required");
  if (!input.isOnline) throw new AgentError("plan_remote_unavailable");
  if (
    execution &&
    (input.executionLeaseVersion !== 1 || !input.hasCommunication)
  )
    throw new AgentError("plan_runner_update_required");
  if (execution?.program.kind !== "cli") return;
  if (
    execution.program.route.tool === "antigravity" &&
    !supportsRunnerAntigravity(input.runnerVersion)
  )
    throw new AgentError("antigravity_runner_update_required");
  if (execution.resultPayloadVersion !== 1 || !input.hasExactPayload)
    throw new AgentError("plan_runner_payload_update_required");
  if (!input.hasOutputJournal || !input.hasLiveHistory)
    throw new AgentError("plan_runner_update_required");
}

/**
 * Whether a runner may route the official Antigravity ACP worker.
 * @param version - The release the runner reported.
 * @returns `true` from {@link ANTIGRAVITY_RUNNER_MINIMUM} on.
 * @remarks
 * A runner keeps the worker script of its installed release. The worker of
 * an earlier release asks `agy acp` for every Pages tool up front, so a step
 * on it would run without its reporting tools; Pages refuses the step until
 * the runner is updated.
 */
export function supportsRunnerAntigravity(
  version: string | undefined,
): boolean {
  return (
    version !== undefined &&
    isStableVersionAtLeast(version, ANTIGRAVITY_RUNNER_MINIMUM)
  );
}
