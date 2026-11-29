import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  beginIteration,
  initialLoopRun,
  initialLoopRuns,
  loopIterationId,
  loopSessionsOf,
  patchIteration,
  patchIterationNode,
  startedLoopRun,
  withLoopSessions,
} from "./AgentPlanLoopRecord";
import {
  frozenLoop,
  iterationOf,
  loopRecord,
  nodeResult,
  planNode,
  sessionRecord,
} from "./AgentPlanLoopTestFixture";

import type { AgentPlanLoop } from "@/definition/AgentPlanLoop";
import type { AgentPlanSnapshot } from "../AgentPlanSnapshot";

const NOW = "2026-02-03T04:05:06.000Z";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  vi.useRealTimers();
});

function memberLoop(): AgentPlanLoop {
  return frozenLoop({
    steps: [
      { id: "agent-1", type: "agent" },
      { id: "script-1", type: "script" },
      {
        id: "group-1",
        type: "group",
        steps: [{ id: "agent-2", type: "agent" }],
      },
    ] as unknown as AgentPlanLoop["steps"],
  });
}

describe("loop record basics", () => {
  it("names an iteration by loop and number", () => {
    expect(loopIterationId("loop-1", 3)).toBe("loop-1#3");
  });

  it("starts a loop waiting and builds one for every loop of a snapshot", () => {
    const loop = frozenLoop({ sessionPolicy: "fresh" });
    expect(initialLoopRun(loop)).toMatchObject({
      id: "loop-1",
      status: "waiting",
      sessionPolicy: "fresh",
      iterations: [],
    });
    const snapshot = {
      plan: { nodes: [planNode({ id: "a", type: "agent" }), loop] },
    } as unknown as AgentPlanSnapshot;
    expect(initialLoopRuns(snapshot).map((entry) => entry.id)).toEqual([
      "loop-1",
    ]);
  });
});

describe("startedLoopRun", () => {
  const count = {
    source: "value",
    parameterId: null,
    effective: 2,
    mode: "max",
  } as const;

  it("records the count and no condition for a loop without one", () => {
    expect(startedLoopRun(loopRecord(), frozenLoop(), count)).toMatchObject({
      status: "running",
      count,
      condition: null,
      startedAt: NOW,
    });
  });

  it("records an active condition and keeps an earlier start time", () => {
    const loop = frozenLoop({
      condition: {
        isEnabled: true,
        sourceNodeId: "a",
        outputPath: "$.end",
        operator: "equals",
        expected: { type: "boolean", value: true },
      },
    });
    const started = startedLoopRun(
      loopRecord({ startedAt: "earlier" }),
      loop,
      count,
    );
    expect(started.startedAt).toBe("earlier");
    expect(started.condition).toEqual({
      isActive: true,
      sourceNodeId: "a",
      outputPath: "$.end",
      expected: { type: "boolean", value: true },
    });
  });
});

describe("iterations", () => {
  it("begins an iteration with every member waiting", () => {
    const next = beginIteration(
      loopRecord(),
      memberLoop(),
      new Map([["agent-1", "Named"]]),
    );
    expect(next.iterations).toHaveLength(1);
    const [iteration] = next.iterations;
    expect(iteration).toMatchObject({
      id: "loop-1#1",
      number: 1,
      status: "running",
      startedAt: NOW,
    });
    expect(iteration?.nodes.map((node) => [node.id, node.name])).toEqual([
      ["agent-1", "Named"],
      ["script-1", "script-1"],
      ["agent-2", "agent-2"],
    ]);
  });

  it("begins a later iteration with explicit node ids", () => {
    const record = loopRecord({ iterations: [iterationOf(1, [])] });
    const next = beginIteration(record, memberLoop(), new Map(), ["only"]);
    expect(next.iterations[1]?.number).toBe(2);
    expect(next.iterations[1]?.nodes.map((node) => node.id)).toEqual(["only"]);
  });

  it("patches only the named iteration", () => {
    const record = loopRecord({
      iterations: [iterationOf(1, []), iterationOf(2, [])],
    });
    const patched = patchIteration(record, 2, { status: "failed" });
    expect(patched.iterations.map((entry) => entry.status)).toEqual([
      "succeeded",
      "failed",
    ]);
  });

  it("patches only the named node and ignores an unknown iteration", () => {
    const record = loopRecord({
      iterations: [
        iterationOf(1, [nodeResult({ id: "a" }), nodeResult({ id: "b" })]),
      ],
    });
    const patched = patchIterationNode(
      record,
      { number: 1, nodeId: "b" },
      { status: "failed" },
    );
    expect(patched.iterations[0]?.nodes.map((node) => node.status)).toEqual([
      "succeeded",
      "failed",
    ]);
    expect(
      patchIterationNode(
        record,
        { number: 9, nodeId: "b" },
        { status: "failed" },
      ),
    ).toBe(record);
  });
});

const loop = memberLoop();

function turnNode(
  id: string,
  session: Parameters<typeof sessionRecord>[0],
): ReturnType<typeof nodeResult> {
  return nodeResult({ id, session: sessionRecord(session) });
}

describe("loop sessions", () => {
  it("describes no session for a member without a turn or a script", () => {
    const record = loopRecord({
      iterations: [
        iterationOf(1, [
          nodeResult({ id: "agent-1", session: null }),
          nodeResult({ id: "script-1" }),
        ]),
      ],
    });
    expect(loopSessionsOf(record, loop, "run", true)).toEqual([]);
  });

  it("describes an open reused session from its loop turns", () => {
    const link = {
      loopId: "loop-1",
      iteration: 1,
      policy: "reuse",
      role: "created",
      turn: 4,
      acpSessionId: "loop-acp",
      nativeSessionId: "loop-native",
    } as const;
    const record = loopRecord({
      iterations: [
        iterationOf(1, [turnNode("agent-1", { loop: link })]),
        iterationOf(2, [turnNode("agent-1", { loop: { ...link, turn: 4 } })]),
      ],
    });
    expect(withLoopSessions(record, loop, "run").sessions).toEqual([
      {
        nodeId: "agent-1",
        key: "run/loop-1/agent-1",
        policy: "reuse",
        state: "open",
        createdInIteration: 1,
        turns: 4,
        instanceId: "instance-1",
        acpSessionId: "loop-acp",
        nativeSessionId: "loop-native",
        closeout: "pending",
      },
    ]);
  });

  it("counts turns and falls back to the runner's session id", () => {
    const record = loopRecord({
      iterations: [
        iterationOf(1, [turnNode("agent-1", { closeout: "confirmed" })]),
        iterationOf(2, [turnNode("agent-1", { closeout: "confirmed" })]),
      ],
    });
    expect(loopSessionsOf(record, loop, "run", true)[0]).toMatchObject({
      state: "closed",
      createdInIteration: null,
      turns: 2,
      acpSessionId: "acp-1",
      nativeSessionId: null,
    });
  });

  it("closes a session of a finished loop even while its closeout is pending", () => {
    const record = loopRecord({
      iterations: [iterationOf(1, [turnNode("agent-1", {})])],
    });
    expect(loopSessionsOf(record, loop, "run", false)[0]?.state).toBe("closed");
  });

  it("does not retain a fresh session", () => {
    const record = loopRecord({
      sessionPolicy: "fresh",
      iterations: [iterationOf(1, [turnNode("agent-1", {})])],
    });
    expect(loopSessionsOf(record, loop, "run", true)[0]).toMatchObject({
      policy: "fresh",
      state: "not_retained",
    });
  });
});

describe("lost loop sessions", () => {
  it("reports a lost session by error code or retired resource", () => {
    const lost = (
      fields: Partial<ReturnType<typeof nodeResult>>,
      events: readonly string[] = [],
    ): ReturnType<typeof loopRecord> =>
      loopRecord({
        iterations: [
          iterationOf(1, [
            nodeResult({
              id: "agent-1",
              session: sessionRecord({ events }),
              ...fields,
            }),
          ]),
        ],
      });
    const stateOf = (
      record: ReturnType<typeof loopRecord>,
    ): string | undefined =>
      loopSessionsOf(record, loop, "run", true)[0]?.state;
    expect(stateOf(lost({ error: "plan_loop_session_lost" }))).toBe("lost");
    expect(stateOf(lost({ error: "plan_group_session_lost" }))).toBe("lost");
    expect(stateOf(lost({}, ["resource session retired: x"]))).toBe("lost");
    expect(stateOf(lost({}, ["other"]))).toBe("open");
  });

  it("does not call the session of a stopped loop lost", () => {
    const record = loopRecord({
      status: "cancelled",
      iterations: [
        iterationOf(1, [
          nodeResult({
            id: "agent-1",
            error: "plan_loop_session_lost",
            session: sessionRecord({}),
          }),
        ]),
      ],
    });
    expect(loopSessionsOf(record, loop, "run", true)[0]?.state).toBe("open");
  });

  it("names a group member's session by its group and reuses it", () => {
    const group = {
      groupId: "group-1",
      adapter: "codex_cli",
      role: "continued",
      creatorStepId: "agent-2",
      turn: 7,
      acpSessionId: null,
      nativeSessionId: "group-native",
    } as const;
    const record = loopRecord({
      sessionPolicy: "fresh",
      iterations: [iterationOf(1, [turnNode("agent-2", { group })])],
    });
    expect(loopSessionsOf(record, loop, "run", false)[0]).toMatchObject({
      key: "run/group-1",
      policy: "reuse",
      state: "open",
      turns: 7,
      acpSessionId: "acp-1",
      nativeSessionId: "group-native",
    });
  });
});
