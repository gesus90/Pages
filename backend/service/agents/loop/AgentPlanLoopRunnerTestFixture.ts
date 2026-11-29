import { vi } from "vitest";

import {
  beginIteration,
  initialLoopRun,
  patchIteration,
} from "./AgentPlanLoopRecord";

import type { Mock } from "vitest";
import type {
  AgentPlanDecision,
  AgentPlanEdge,
  AgentPlanRun,
  AgentPlanStep,
  AgentPlanStepResult,
} from "@/definition/AgentPlan";
import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type {
  AgentPlanLoopIteration,
  AgentPlanLoopRun,
} from "@/definition/AgentPlanLoopRun";
import type { AgentPlanScript } from "@/definition/AgentPlanScript";
import type { AgentPlanSnapshot } from "../AgentPlanSnapshot";
import type { LoopHost } from "./AgentPlanLoopHost";
import type { LoopIterationOutcome } from "./AgentPlanLoopIterationRunner";

/** A partial value standing in for a large record whose other fields a test never reads. */
export function stub<Target>(value: unknown): Target {
  return value as Target;
}

/** The frozen snapshot of an agent member; `claude_code` runs as an ACP session. */
export function stepEntry(
  id: string,
  extra: Record<string, unknown> = {},
): unknown {
  return {
    step: { id, type: "agent", bindings: {} },
    name: id,
    provider: "claude_code",
    prepared: { parameters: { values: {} } },
    ...extra,
  };
}

/** An agent member of a test loop. */
export function agent(id: string): AgentPlanStep {
  return stub<AgentPlanStep>({ id, type: "agent", name: id });
}

/** A script member of a test loop. */
export function script(id: string): AgentPlanScript {
  return stub<AgentPlanScript>({ id, type: "script", name: id });
}

/** A decision of a test loop; a model decision when `mode` says so. */
export function decision(
  id: string,
  extra: Partial<AgentPlanDecision> = {},
): AgentPlanDecision {
  return stub<AgentPlanDecision>({ id, type: "decision", ...extra });
}

/** An execution edge between two nodes. */
export function flow(from: string, to: string): AgentPlanEdge {
  return { from, to, fromPort: "flow-out", toPort: "flow-in" };
}

/** A loop with the defaults of a plain counting loop. */
export function makeLoop(extra: Partial<AgentPlanLoop> = {}): AgentPlanLoop {
  return stub<AgentPlanLoop>({
    id: "loop",
    type: "loop",
    name: "Loop",
    steps: [],
    edges: [],
    runs: 2,
    runsSource: "value",
    bindings: {},
    countMode: "max",
    sessionPolicy: "fresh",
    condition: null,
    ...extra,
  });
}

/** The result of a node of an iteration; it waits unless told otherwise. */
export function result(
  id: string,
  extra: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status: "waiting",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...extra,
  };
}

/** One recorded iteration of a test loop. */
export function iterationOf(
  number: number,
  nodes: readonly AgentPlanStepResult[],
  extra: Partial<AgentPlanLoopIteration> = {},
): AgentPlanLoopIteration {
  return {
    id: `loop#${number}`,
    number,
    status: "running",
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: null,
    nodes,
    condition: { state: "not_evaluated", reason: "incomplete" },
    error: null,
    ...extra,
  };
}

/** The recorded state of a started test loop. */
export function startedRecord(
  loop: AgentPlanLoop,
  extra: Partial<AgentPlanLoopRun> = {},
): AgentPlanLoopRun {
  return {
    ...initialLoopRun(loop),
    status: "running",
    count: { source: "value", parameterId: null, effective: 2, mode: "max" },
    ...extra,
  };
}

/** How a test steers the host: every field may change while the loop runs. */
export interface HostControl {
  record: AgentPlanLoopRun | undefined;
  snapshot: AgentPlanSnapshot;
  run: AgentPlanRun;
  canDispatch: boolean;
  isPausing: boolean;
  /** The entry a stack trigger hands over; `null` for a used-up stack. */
  stackEntry: string | null;
  readonly controller: AbortController;
}

/** A host double with the recorded calls its tests read. */
export interface HostDouble {
  readonly host: LoopHost;
  readonly control: HostControl;
  readonly update: Mock<LoopHost["update"]>;
  readonly triggerStack: Mock<LoopHost["triggerStack"]>;
  readonly authorize: Mock<LoopHost["authorize"]>;
}

/** The snapshot of a plan that holds only the loop and the given nodes. */
export function snapshotOf(
  loop: AgentPlanLoop,
  extra: Record<string, unknown> = {},
): AgentPlanSnapshot {
  return stub<AgentPlanSnapshot>({
    plan: { nodes: [loop], edges: [] },
    steps: [],
    ...extra,
  });
}

/** A host that applies every change to one record, like the engine does. */
export function createHost(
  loop: AgentPlanLoop,
  init: Partial<Omit<HostControl, "controller">> = {},
): HostDouble {
  const control: HostControl = {
    record: undefined,
    snapshot: snapshotOf(loop),
    run: stub<AgentPlanRun>({ id: "run" }),
    canDispatch: true,
    isPausing: false,
    stackEntry: "entry",
    controller: new AbortController(),
    ...init,
  };
  const update = vi.fn<LoopHost["update"]>((...[, change]) => {
    control.record = change(control.record ?? initialLoopRun(loop));
    return Promise.resolve(control.record);
  });
  const triggerStack = vi.fn<LoopHost["triggerStack"]>((...[, target]) => {
    // The engine stores the handover and the node of the stack in one write.
    control.record = withStackResult(
      control.record,
      target,
      control.stackEntry,
    );
    return Promise.resolve({
      entryId: control.stackEntry,
      position: 1,
      total: 1,
    });
  });
  const authorize = vi.fn<LoopHost["authorize"]>(() => Promise.resolve());
  const host: LoopHost = {
    signal: control.controller.signal,
    run: () => control.run,
    snapshot: () => control.snapshot,
    canDispatch: () => control.canDispatch,
    isPausing: () => control.isPausing,
    authorize,
    current: () => control.record,
    update,
    triggerStack,
  };
  return { host, control, update, triggerStack, authorize };
}

function withStackResult(
  record: AgentPlanLoopRun | undefined,
  target: { readonly number: number; readonly stackId: string },
  entryId: string | null,
): AgentPlanLoopRun | undefined {
  return (
    record && {
      ...record,
      iterations: record.iterations.map((entry) =>
        entry.number === target.number
          ? {
              ...entry,
              nodes: entry.nodes.map((node) =>
                node.id === target.stackId
                  ? {
                      ...node,
                      status: "succeeded" as const,
                      stack: { entryId, position: 1, total: 1 },
                    }
                  : node,
              ),
            }
          : entry,
      ),
    }
  );
}

/** Starts the first iteration of a loop in the host, as the loop runner does. */
export function beginFirstIteration(
  double: HostDouble,
  loop: AgentPlanLoop,
  ids: readonly string[],
): void {
  double.control.record = beginIteration(
    double.control.record ?? startedRecord(loop),
    loop,
    new Map(),
    ids,
  );
}

/** What an iteration run of the loop runner does in a test. */
export interface ScriptedIteration {
  readonly outcome: LoopIterationOutcome;
  /** The nodes the iteration leaves behind; one succeeded `a` by default. */
  readonly nodes?: readonly AgentPlanStepResult[];
  /** Drops the iteration from the record, as a lost write would. */
  readonly isLost?: boolean;
}

/** The call of the iteration runner a scripted double answers. */
export interface IterationCall {
  readonly loop: AgentPlanLoop;
  readonly number: number;
  readonly host: LoopHost;
}

/** Lets the double of the iteration runner leave the scripted iterations behind, one per call. */
export function scriptIterations(
  run: Mock<(target: IterationCall) => Promise<LoopIterationOutcome>>,
  double: HostDouble,
  plan: readonly ScriptedIteration[],
): void {
  let calls = 0;
  run.mockImplementation((target) => {
    const step = plan[calls];
    calls += 1;
    if (!step) return Promise.reject(new Error("unexpected iteration"));
    const record = double.control.record ?? initialLoopRun(target.loop);
    double.control.record = step.isLost
      ? { ...record, iterations: [] }
      : patchIteration(record, target.number, {
          nodes: step.nodes ?? [
            result("a", { status: "succeeded", output: "ok" }),
          ],
        });
    return Promise.resolve(step.outcome);
  });
}
