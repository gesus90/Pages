import { isPlanWriterWaitActive } from "./AgentPlanRunState";

import type { AgentPlanRun } from "./AgentPlan";

/**
 * The reasons a reader may be told for a waiting run.
 * @remarks
 * The first three name why the workspace is not free, the last two why the
 * scheduler holds the next step back. Every other recorded reason stays out.
 */
export const AGENT_PLAN_RUN_WAIT_REASONS = [
  "reserved_for_resume",
  "writer_reserved",
  "release_pending",
  "capacity",
  "memory",
] as const;

export type AgentPlanRunWaitReason =
  (typeof AGENT_PLAN_RUN_WAIT_REASONS)[number];

/** What a run waits for: the workspace write resource, or the admission of its next step. */
export type AgentPlanRunWaitKind = "workspace" | "admission";

/** What a waiting run tells a reader; every field but the kind is optional. */
export interface AgentPlanRunWait {
  readonly kind: AgentPlanRunWaitKind;
  /** A public reason; absent for any other recorded reason. */
  readonly reason?: AgentPlanRunWaitReason;
  /** When the wait for the workspace began; only for `workspace`. */
  readonly since?: string;
}

/** The facts of a run that decide its wait. */
export type AgentPlanRunWaitFacts = Pick<
  AgentPlanRun,
  | "status"
  | "stopRequested"
  | "isWaitingForWorkspace"
  | "workspaceWait"
  | "workspaceWaitingSince"
  | "waitReason"
>;

/**
 * Recognizes a reason a reader may be told.
 * @param input - The recorded reason.
 * @returns Whether the reason is one of {@link AGENT_PLAN_RUN_WAIT_REASONS}.
 */
export function isAgentPlanRunWaitReason(
  input: unknown,
): input is AgentPlanRunWaitReason {
  return AGENT_PLAN_RUN_WAIT_REASONS.some((reason) => reason === input);
}

function withReason(reason: unknown): Pick<AgentPlanRunWait, "reason"> {
  return isAgentPlanRunWaitReason(reason) ? { reason } : {};
}

/**
 * Names what a run waits for before it can start its next step.
 * @param run - The stored view of the run.
 * @returns The wait with every public reason, or `undefined` while the run
 * does not wait. A run that is not running or already stops never waits.
 * @remarks
 * The workspace wait takes precedence over an admission wait. This is the
 * complete wait, so it is no answer for a reader: {@link visiblePlanRunWait}
 * cuts it down to what the reader's rights allow.
 */
export function planRunWait(
  run: AgentPlanRunWaitFacts,
): AgentPlanRunWait | undefined {
  if (isPlanWriterWaitActive(run)) {
    return {
      kind: "workspace",
      ...withReason(run.workspaceWait?.reason),
      ...(run.workspaceWaitingSince
        ? { since: run.workspaceWaitingSince }
        : {}),
    };
  }

  if (run.status !== "running" || run.stopRequested || !run.waitReason) {
    return undefined;
  }

  return { kind: "admission", ...withReason(run.waitReason) };
}

/**
 * Cuts the wait of a run down to what a reader may see.
 * @param wait - The complete wait of the run.
 * @param canIdentify - Whether the reader may start the plan and either
 * started the run or administers the plan; the plan page decides the same.
 * @returns Every reader learns that a workspace wait exists and since when.
 * The reason is for the reader who may identify the run, and so is the whole
 * admission wait: anyone else gets `undefined` for it.
 */
export function visiblePlanRunWait(
  wait: AgentPlanRunWait | undefined,
  canIdentify: boolean,
): AgentPlanRunWait | undefined {
  if (wait === undefined) {
    return undefined;
  }

  if (canIdentify) {
    return wait;
  }

  if (wait.kind === "admission") {
    return undefined;
  }

  return { kind: "workspace", ...(wait.since ? { since: wait.since } : {}) };
}
