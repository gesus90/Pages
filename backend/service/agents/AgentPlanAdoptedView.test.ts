import { beforeEach, describe, expect, it, vi } from "vitest";

import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";

import {
  adoptedPlanView,
  reconcileAdoptedRun,
  withAdoptedSession,
} from "./AgentPlanAdoptedView";

import type { LocalSessions } from "@/backend/agents/local/LocalSessions";
import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";

const mocks = vi.hoisted(() => ({
  readOwnedScript: vi.fn(),
  endInterruptedSession: vi.fn(),
}));

vi.mock("./AgentPlanScriptOwner", () => ({
  readOwnedScript: mocks.readOwnedScript,
}));
vi.mock("./AgentPlanRecovery", () => ({
  endInterruptedSession: mocks.endInterruptedSession,
}));

/** Builds a value of a type whose other fields the code under test never reads. */
function fake<T>(value: unknown): T {
  return value as T;
}

function step(
  id: string,
  overrides: Partial<AgentPlanStepResult> = {},
): AgentPlanStepResult {
  return {
    id,
    name: id,
    status: "running",
    isBlocked: false,
    cancellation: "none",
    output: null,
    error: null,
    ...overrides,
  };
}

function session(
  overrides: Record<string, unknown> = {},
): NonNullable<AgentPlanStepResult["session"]> {
  return fake({
    instanceId: "instance-1",
    attemptId: "attempt-1",
    runner: "cli",
    ...overrides,
  });
}

function runOf(
  steps: readonly AgentPlanStepResult[],
  overrides: Partial<AgentPlanRun> = {},
): AgentPlanRun {
  return {
    id: "run-1",
    planId: "plan-1",
    planRevision: 1,
    planName: "Plan",
    userId: "user-1",
    startedAt: "2026-01-01T00:00:00Z",
    status: "running",
    stopRequested: false,
    steps,
    ...overrides,
  };
}

function sessions(
  state: {
    readonly has?: boolean;
    readonly hasEnded?: boolean;
    readonly unverified?: readonly string[];
  } = {},
): LocalSessions {
  return fake({
    has: () => state.has ?? false,
    hasEnded: () => state.hasEnded ?? false,
    unverified: () => new Set(state.unverified ?? []),
  });
}

const snapshot = fake<AgentPlanSnapshot>({
  plan: { nodes: [{ id: "loop-1", type: "loop" }] },
});

beforeEach(() => {
  vi.clearAllMocks();
});

const PRESERVED: readonly {
  readonly label: string;
  readonly overrides: Partial<AgentPlanStepResult>;
}[] = [
  { label: "a step that is not running", overrides: { status: "succeeded" } },
  { label: "a remote step", overrides: { remote: fake({}) } },
  {
    label: "a script with a pending closeout",
    overrides: { script: fake({ closeout: "pending" }) },
  },
  {
    label: "a step on the local runner connection",
    overrides: {
      execution: fake({
        target: { kind: "remote", connectionId: LOCAL_RUNNER_CONNECTION_ID },
      }),
    },
  },
  { label: "a loop", overrides: { id: "loop-1" } },
];

describe("adoptedPlanView", () => {
  it("fails unavailable work with the reason of its kind", () => {
    const view = adoptedPlanView(
      runOf([step("a"), step("b", { session: session() })]),
      snapshot,
      sessions(),
    );
    expect(view.steps.map(({ status, error }) => [status, error])).toEqual([
      ["failed", "plan_interrupted"],
      ["failed", "plan_local_owner_unverified"],
    ]);
  });

  it.each(PRESERVED)("preserves $label", ({ overrides }) => {
    const original = step("a", overrides);
    const view = adoptedPlanView(runOf([original]), snapshot, sessions());
    expect(view.steps).toEqual([original]);
  });

  it("preserves a proven local session and the work of a paused run", () => {
    const owned = step("a", { session: session() });
    expect(
      adoptedPlanView(runOf([owned]), snapshot, sessions({ has: true })).steps,
    ).toEqual([owned]);
    const api = step("a", { session: session({ runner: "api" }) });
    const script = step("b", { script: fake({ closeout: "done" }) });
    expect(
      adoptedPlanView(
        runOf([api, script], { status: "paused" }),
        snapshot,
        sessions(),
      ).steps,
    ).toEqual([api, script]);
    const remoteOther = step("c", {
      execution: fake({ target: { kind: "remote", connectionId: "other" } }),
    });
    expect(
      adoptedPlanView(runOf([remoteOther]), snapshot, sessions()).steps[0],
    ).toMatchObject({ status: "failed" });
    const local = step("d", {
      execution: fake({ target: { kind: "local" } }),
    });
    expect(
      adoptedPlanView(runOf([local]), snapshot, sessions()).steps[0],
    ).toMatchObject({ status: "failed" });
  });
});

describe("adoptedPlanView restarts", () => {
  it("restarts a step of a paused run whose owner has ended", () => {
    const ended = step("a", {
      groupId: "group",
      role: "closeout",
      session: session(),
      output: "x",
    });
    const unverified = step("b", {
      status: "failed",
      error: "plan_local_owner_unverified",
      session: session(),
    });
    const view = adoptedPlanView(
      runOf([ended, unverified], { status: "pausing" }),
      snapshot,
      sessions({ hasEnded: true }),
    );
    expect(view.steps).toEqual([
      {
        id: "a",
        groupId: "group",
        role: "closeout",
        name: "a",
        status: "paused",
        isBlocked: false,
        cancellation: "none",
        output: null,
        error: null,
      },
      view.steps[1],
    ]);
    expect(view.steps[1]).toMatchObject({ id: "b", status: "paused" });
    expect(view.steps[1]).not.toHaveProperty("groupId");
  });

  it("does not restart when the run is not paused, has no session or another error", () => {
    const ended = step("a", { session: session() });
    expect(
      adoptedPlanView(runOf([ended]), snapshot, sessions({ hasEnded: true }))
        .steps[0],
    ).toMatchObject({ status: "failed" });
    const none = step("b");
    expect(
      adoptedPlanView(
        runOf([none], { status: "paused" }),
        snapshot,
        sessions({ hasEnded: true }),
      ).steps[0],
    ).toMatchObject({ status: "failed" });
    const other = step("c", {
      status: "failed",
      error: "boom",
      session: session(),
    });
    expect(
      adoptedPlanView(
        runOf([other], { status: "paused" }),
        snapshot,
        sessions({ hasEnded: true }),
      ).steps[0],
    ).toMatchObject({ status: "failed", error: "boom" });
  });

  it("restores the members of loop iterations as waiting", () => {
    const member = step("m", { session: session() });
    const view = adoptedPlanView(
      runOf([], {
        status: "paused",
        loops: fake([
          { id: "loop-1", iterations: [{ index: 1, nodes: [member] }] },
        ]),
      }),
      snapshot,
      sessions({ hasEnded: true }),
    );
    expect(view.loops?.[0].iterations[0].nodes[0]).toMatchObject({
      id: "m",
      status: "waiting",
    });
  });
});

describe("withAdoptedSession", () => {
  it("replaces the record of the same attempt everywhere", () => {
    const record = session({ attemptId: "attempt-1", marker: true });
    const same = step("a", { session: session() });
    const other = step("b", { session: session({ attemptId: "other" }) });
    const run = withAdoptedSession(
      runOf([same, other], {
        loops: fake([{ id: "l", iterations: [{ index: 1, nodes: [same] }] }]),
      }),
      fake<AgentPlanSessionRecord>(record),
    );
    expect(run.steps[0].session).toBe(record);
    expect(run.steps[1]).toBe(other);
    expect(run.loops?.[0].iterations[0].nodes[0].session).toBe(record);
    expect(
      withAdoptedSession(runOf([]), fake<AgentPlanSessionRecord>(record)).loops,
    ).toBeUndefined();
  });
});

describe("reconcileAdoptedRun", () => {
  it("takes over a script that is still owned and ends one that is not", async () => {
    const pending = step("a", {
      script: fake({ closeout: "pending", instanceId: "script-1" }),
    });
    const owned = { closeout: "pending", instanceId: "script-1", marker: 1 };
    mocks.readOwnedScript.mockResolvedValueOnce(owned);
    mocks.endInterruptedSession.mockImplementation(async (value) => value);
    const run = await reconcileAdoptedRun(runOf([pending]), sessions());
    expect(run.steps[0]).toMatchObject({ script: owned });
    mocks.readOwnedScript.mockResolvedValueOnce(null);
    await reconcileAdoptedRun(runOf([pending]), sessions());
    expect(mocks.endInterruptedSession).toHaveBeenCalledWith(
      pending,
      "2026-01-01T00:00:00Z",
    );
  });

  it("keeps a step of an api, remote or proven local owner", async () => {
    const api = step("a", { session: session({ runner: "api" }) });
    const remote = step("b", { remote: fake({}) });
    const owned = step("c", { session: session() });
    expect(
      (
        await reconcileAdoptedRun(
          runOf([api], { status: "paused" }),
          sessions(),
        )
      ).steps,
    ).toEqual([api]);
    expect(
      (await reconcileAdoptedRun(runOf([remote]), sessions())).steps,
    ).toEqual([remote]);
    expect(
      (await reconcileAdoptedRun(runOf([owned]), sessions({ has: true })))
        .steps,
    ).toEqual([owned]);
    expect(mocks.endInterruptedSession).not.toHaveBeenCalled();
  });

  it("fails an owner that is unverified and ends everything else", async () => {
    const unverified = step("a", { session: session() });
    const loose = step("b");
    mocks.endInterruptedSession.mockResolvedValue("ended");
    const run = await reconcileAdoptedRun(
      runOf([unverified, loose]),
      sessions({ unverified: ["instance-1"] }),
    );
    expect(run.steps[0]).toMatchObject({
      session: { closeout: "failed" },
      error: "plan_local_owner_unverified",
    });
    expect(run.steps[1]).toBe("ended");
    const notListed = await reconcileAdoptedRun(
      runOf([unverified]),
      sessions(),
    );
    expect(notListed.steps[0]).toBe("ended");
  });

  it("reconciles the members of loop iterations", async () => {
    const member = step("m");
    mocks.endInterruptedSession.mockResolvedValue("ended");
    const run = await reconcileAdoptedRun(
      runOf([], {
        loops: fake([{ id: "l", iterations: [{ index: 1, nodes: [member] }] }]),
      }),
      sessions(),
    );
    expect(run.loops?.[0].iterations[0].nodes).toEqual(["ended"]);
    expect(await reconcileAdoptedRun(runOf([]), sessions())).not.toHaveProperty(
      "loops",
    );
  });
});
