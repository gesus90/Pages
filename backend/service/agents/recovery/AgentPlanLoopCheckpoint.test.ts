import { describe, expect, it, vi } from "vitest";

import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";

import {
  loopIterationCheckpoints,
  requireImmutableIterations,
} from "./AgentPlanLoopCheckpoint";
import {
  loopIteration,
  loopRun,
  runOf,
  sessionRecord,
  stepResult,
} from "./AgentPlanRecoveryTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanLoopSessionLink } from "@/definition/AgentPlanSession";

function digestOf(node: AgentPlanStepResult): string {
  return planContentDigest(node.output);
}

const link: AgentPlanLoopSessionLink = {
  loopId: "loop",
  iteration: 1,
  policy: "reuse",
  role: "created",
  turn: 1,
  acpSessionId: null,
  nativeSessionId: null,
};

const member = stepResult({
  id: "member",
  status: "succeeded",
  output: "done",
});

describe("loopIterationCheckpoints", () => {
  it("returns nothing for runs without loops", () => {
    expect(loopIterationCheckpoints(runOf(), runOf())).toEqual([]);
  });

  it("captures an iteration that succeeded since the last write", () => {
    const withSession = stepResult({
      id: "session-member",
      status: "succeeded",
      output: "text",
      session: sessionRecord({ attemptId: "attempt", loop: link }),
    });
    const iteration = loopIteration({
      endedAt: "2026-01-02T00:00:00.000Z",
      nodes: [member, withSession],
    });
    const run = runOf({
      id: "run-1",
      loops: [loopRun({ iterations: [iteration] })],
    });

    const [checkpoint] = loopIterationCheckpoints(runOf(), run);

    expect(checkpoint).toMatchObject({
      schemaVersion: 1,
      runId: "run-1",
      loopId: "loop",
      iteration: 1,
      completedAt: "2026-01-02T00:00:00.000Z",
      count: { effective: 2 },
    });
    expect(checkpoint?.nodes).toEqual([
      {
        id: "member",
        status: "succeeded",
        output: "done",
        outputDigest: planContentDigest("done"),
        session: null,
      },
      {
        id: "session-member",
        status: "succeeded",
        output: "text",
        outputDigest: planContentDigest("text"),
        session: {
          attemptId: "attempt",
          instanceId: "instance",
          sessionId: "session",
          loop: link,
        },
      },
    ]);
  });

  it("fills in missing ids of a session and the time of an open end", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-03T00:00:00.000Z"));
    const bare = stepResult({
      id: "bare",
      status: "succeeded",
      session: sessionRecord(),
    });
    const run = runOf({
      loops: [loopRun({ iterations: [loopIteration({ nodes: [bare] })] })],
    });

    const [checkpoint] = loopIterationCheckpoints(runOf(), run);
    vi.useRealTimers();

    expect(checkpoint?.completedAt).toBe("2026-03-03T00:00:00.000Z");
    expect(checkpoint?.nodes[0]?.session).toEqual({
      attemptId: null,
      instanceId: "instance",
      sessionId: "session",
      loop: null,
    });
  });
});

describe("loopIterationCheckpoints selection", () => {
  it("captures an iteration that is new in a stored loop", () => {
    const previous = runOf({ loops: [loopRun({ iterations: [] })] });
    const run = runOf({
      loops: [loopRun({ iterations: [loopIteration()] })],
    });

    expect(loopIterationCheckpoints(previous, run)).toHaveLength(1);
  });

  it("skips an iteration that succeeded before", () => {
    const loops = [loopRun({ iterations: [loopIteration()] })];

    expect(
      loopIterationCheckpoints(runOf({ loops }), runOf({ loops })),
    ).toEqual([]);
  });

  it("skips an iteration that has not succeeded", () => {
    const failed = loopIteration({ status: "failed" });
    const run = runOf({ loops: [loopRun({ iterations: [failed] })] });

    expect(loopIterationCheckpoints(runOf(), run)).toEqual([]);
  });

  it("refuses a succeeded iteration of a loop without a count", () => {
    const run = runOf({
      loops: [loopRun({ count: null, iterations: [loopIteration()] })],
    });

    expect(() => loopIterationCheckpoints(runOf(), run)).toThrow(
      expect.objectContaining({ code: "checkpoint_invalid" }),
    );
  });
});

describe("requireImmutableIterations", () => {
  const node = stepResult({ id: "member", output: "same" });

  function runWith(
    overrides: Parameters<typeof loopRun>[0],
    iteration = loopIteration({ nodes: [node] }),
  ): ReturnType<typeof runOf> {
    return runOf({
      loops: [loopRun({ iterations: [iteration], ...overrides })],
    });
  }

  function refusal(
    previous: ReturnType<typeof runOf>,
    run: ReturnType<typeof runOf>,
  ): void {
    expect(() => requireImmutableIterations(previous, run, digestOf)).toThrow(
      expect.objectContaining({ code: "checkpoint_invalid" }),
    );
  }

  it("accepts runs without loops or without completed iterations", () => {
    const open = loopIteration({ status: "running" });

    expect(() =>
      requireImmutableIterations(runOf(), runOf(), digestOf),
    ).not.toThrow();
    expect(() =>
      requireImmutableIterations(runWith({}, open), runWith({}), digestOf),
    ).not.toThrow();
  });

  it("accepts an unchanged iteration", () => {
    expect(() =>
      requireImmutableIterations(runWith({}), runWith({}), digestOf),
    ).not.toThrow();
  });

  it("accepts a changed part that the digest leaves out", () => {
    const later = stepResult({ id: "member", output: "same", error: "late" });
    const next = runWith({}, loopIteration({ nodes: [later] }));

    expect(() =>
      requireImmutableIterations(runWith({}), next, digestOf),
    ).not.toThrow();
  });

  it("refuses a loop or iteration that vanished or reopened", () => {
    refusal(runWith({}), runOf());
    refusal(runWith({}), runWith({}, loopIteration({ number: 2 })));
    refusal(runWith({}), runWith({}, loopIteration({ status: "running" })));
  });

  it("refuses a changed count", () => {
    const count = {
      source: "stack",
      parameterId: null,
      effective: 5,
      mode: "expected",
    } as const;

    refusal(runWith({}), runWith({ count }));
  });

  it("refuses a changed condition", () => {
    const changed = loopIteration({
      nodes: [node],
      condition: { state: "failed", code: "plan_loop_output_missing" },
    });

    refusal(runWith({}), runWith({}, changed));
  });

  it("refuses a changed number of nodes", () => {
    refusal(runWith({}), runWith({}, loopIteration({ nodes: [] })));
  });

  it("refuses a changed result of a node", () => {
    const other = stepResult({ id: "member", output: "different" });

    refusal(runWith({}), runWith({}, loopIteration({ nodes: [other] })));
  });
});
