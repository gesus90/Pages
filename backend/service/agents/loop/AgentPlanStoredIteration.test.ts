import { describe, expect, it } from "vitest";

import {
  storedPlanIteration,
  storedPlanNodeInput,
} from "./AgentPlanStoredIteration";
import {
  iterationOf,
  loopRecord,
  nodeResult,
  sessionRecord,
} from "./AgentPlanLoopTestFixture";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { AgentPlanStepSnapshot } from "../AgentPlanSnapshot";

function attempt(
  attemptId: string | undefined,
  extra: Partial<AgentPlanSessionRecord> = {},
): ReturnType<typeof nodeResult> {
  return nodeResult({
    id: "m",
    session: sessionRecord({ attemptId, ...extra }),
  });
}

function runOf(...loops: ReturnType<typeof loopRecord>[]): AgentPlanRun {
  return { id: "r", steps: [], loops } as unknown as AgentPlanRun;
}

describe("storedPlanIteration", () => {
  const stored = loopRecord({
    iterations: [
      iterationOf(1, [nodeResult({ id: "m", session: null })]),
      iterationOf(2, [attempt("a-2")]),
    ],
  });

  it("finds nothing without an attempt", () => {
    expect(
      storedPlanIteration(runOf(stored), nodeResult({ id: "m" })),
    ).toBeUndefined();
    expect(
      storedPlanIteration(runOf(stored), attempt(undefined)),
    ).toBeUndefined();
  });

  it("finds the iteration that holds the attempt", () => {
    expect(storedPlanIteration(runOf(stored), attempt("a-2"))).toBe(2);
  });

  it("falls back to the loop link of the result, or to nothing", () => {
    const loop = {
      loopId: "loop-1",
      iteration: 5,
      policy: "reuse",
      role: "created",
      turn: 1,
      acpSessionId: null,
      nativeSessionId: null,
    } as const;
    expect(storedPlanIteration(runOf(stored), attempt("x", { loop }))).toBe(5);
    expect(storedPlanIteration(runOf(stored), attempt("x"))).toBeUndefined();
    expect(
      storedPlanIteration({ ...runOf(), loops: undefined }, attempt("x")),
    ).toBeUndefined();
  });
});

describe("storedPlanNodeInput", () => {
  const step = {
    step: { id: "m", bindings: { in: { kind: "previous", stepId: "a" } } },
    prepared: { parameters: { values: {} } },
  } as unknown as AgentPlanStepSnapshot;

  it("returns the run and step unchanged when no iteration holds the attempt", () => {
    const run = runOf(loopRecord({ iterations: [iterationOf(1, [])] }));
    expect(storedPlanNodeInput(run, step, attempt("x"))).toEqual({ run, step });
    expect(storedPlanNodeInput(run, step, nodeResult({ id: "m" }))).toEqual({
      run,
      step,
    });
    const bare = { ...run, loops: undefined };
    expect(storedPlanNodeInput(bare, step, attempt("x")).run).toBe(bare);
  });

  it("rebuilds the member view with the previous iteration's result", () => {
    const earlier = nodeResult({ id: "a", output: "first" });
    const run = runOf(
      loopRecord({
        iterations: [
          iterationOf(1, [earlier]),
          iterationOf(2, [attempt("a-2")]),
        ],
      }),
    );
    const input = storedPlanNodeInput(run, step, attempt("a-2"));
    expect(input.step.step.bindings.in).toEqual({
      kind: "result",
      stepId: "previous:a",
    });
    expect(input.run.steps.map((entry) => entry.id)).toEqual([
      "m",
      "previous:a",
    ]);
  });

  it("skips loops that do not hold the attempt before the one that does", () => {
    const run = runOf(
      loopRecord({ id: "other", iterations: [iterationOf(1, [attempt("z")])] }),
      loopRecord({ iterations: [iterationOf(1, [attempt("a-1")])] }),
    );
    const input = storedPlanNodeInput(run, step, attempt("a-1"));
    expect(input.step.step.bindings).toEqual({});
  });
});
