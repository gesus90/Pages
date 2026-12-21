import { createHash } from "node:crypto";

import { planRunWait } from "@/definition/AgentPlanRunWait";

import { failureReason } from "./AgentPlanRunTransitions";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";

const STATE_KEY_LENGTH = 16;

/** Additional visible fields a reader tracks on each step and loop member. */
export type PlanStepProjection = (
  step: AgentPlanStepResult,
  run: AgentPlanRun,
) => unknown;

/** The stored start and end of a loop or an iteration, only for a reader that tracks details. */
function timeState(
  record: {
    readonly startedAt: string | null;
    readonly endedAt: string | null;
  },
  detail: PlanStepProjection | undefined,
): (string | null)[] {
  return detail ? [record.startedAt, record.endedAt] : [];
}

function stepState(step: AgentPlanStepResult): unknown[] {
  return [
    step.id,
    step.status,
    step.isBlocked,
    step.activation ?? null,
    step.history?.length ?? 0,
    step.branch ?? null,
  ];
}

/**
 * Describes everything of a run that its structure view shows.
 * @param run - The stored view of the run.
 * @param detail - Optional projection for readers watching attempt changes.
 * @returns A text that changes exactly when the state of the run, of a node,
 * of a loop or of one of its iterations, the failure or the end changes.
 * @remarks
 * Results, outputs, sessions and progress records are no part of it, so a
 * write that only records progress keeps it. Nested states count as much as
 * the outer ones: a new iteration or a member that starts inside a running
 * loop changes the text although no outer step changes. A reader that tracks
 * details also tracks what the run waits for, so the start, a change and the
 * end of the wait change it; a run that does not wait adds nothing. It also
 * tracks the start and the end time of every loop and iteration: a time that
 * is stored after the state changed, as the end of the last iteration or of
 * the loop, changes it again, so a reader learns of it.
 */
export function planRunVisibleState(
  run: AgentPlanRun,
  detail?: PlanStepProjection,
): string {
  const visibleStep = (step: AgentPlanStepResult): unknown[] => {
    const fields = stepState(step);
    if (detail) fields.push(detail(step, run));
    return fields;
  };
  const wait = detail ? planRunWait(run) : undefined;
  return JSON.stringify([
    run.status,
    run.endedAt ?? null,
    run.controlError ?? null,
    failureReason(run),
    run.steps.map(visibleStep),
    (run.loops ?? []).map((loop) => [
      loop.id,
      loop.status,
      loop.completion,
      loop.count?.effective ?? null,
      ...timeState(loop, detail),
      loop.iterations.map((iteration) => [
        iteration.number,
        iteration.status,
        ...timeState(iteration, detail),
        iteration.nodes.map(visibleStep),
      ]),
    ]),
    ...(wait ? [wait] : []),
  ]);
}

/**
 * A short key of {@link planRunVisibleState}.
 * @param run - The stored view of the run.
 * @param detail - The same projection as the reader uses for change notifications.
 * @returns 16 hexadecimal digits; equal keys stand for an equal visible state.
 */
export function planRunStateKey(
  run: AgentPlanRun,
  detail?: PlanStepProjection,
): string {
  return createHash("sha256")
    .update(planRunVisibleState(run, detail))
    .digest("hex")
    .slice(0, STATE_KEY_LENGTH);
}
