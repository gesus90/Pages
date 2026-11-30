import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  completedPlanWorkCheckpoint,
  guardPlanWorkDispatch,
  settlePlanWorkResult,
} from "./AgentPlanWorkDispatch";
import { planWorkStep } from "./AgentPlanWorkContext";
import { createPlanCheckpoint } from "./recovery/AgentPlanCheckpoint";
import { runnerPlanCheckpoint } from "../runner/RunnerPlanCheckpoint";

import type { AgentPlanNode } from "@/definition/AgentPlan";
import type { ActivePlanRun } from "./AgentPlanRunState";
import type { AgentPlanWorkGate } from "./AgentPlanWorkGate";

vi.mock("./AgentPlanWorkContext", () => ({ planWorkStep: vi.fn() }));
vi.mock("./recovery/AgentPlanCheckpoint", () => ({
  createPlanCheckpoint: vi.fn(() => "checkpoint"),
}));
vi.mock("../runner/RunnerPlanCheckpoint", () => ({
  runnerPlanCheckpoint: vi.fn(() => "runner-checkpoint"),
}));

/** Narrows a deliberately partial test double to the type the code under test expects. */
function cast<T>(value: unknown): T {
  return value as T;
}

const gateMocks = {
  verify: vi.fn(),
  preflight: vi.fn(),
  settle: vi.fn(),
};
const gate = cast<AgentPlanWorkGate>(gateMocks);

interface ActiveOptions {
  readonly edges?: readonly object[];
  readonly steps?: readonly object[];
  readonly remoteSteps?: readonly object[];
}

function activeOf(options: ActiveOptions = {}): ActivePlanRun {
  return {
    snapshot: {
      plan: { edges: options.edges ?? [] },
      remoteSteps: options.remoteSteps,
    },
    view: { id: "run", userId: "user", steps: options.steps ?? [] },
  } as unknown as ActivePlanRun;
}

function gatedStep(ids: readonly string[]): void {
  vi.mocked(planWorkStep).mockImplementation(
    (snapshot, id) =>
      (ids.includes(id) ? { completionGate: true } : {}) as never,
  );
}

function nodeOf(options: object): AgentPlanNode {
  return { id: "n", type: "agent", ...options } as unknown as AgentPlanNode;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(planWorkStep).mockReturnValue(null);
});

describe("guardPlanWorkDispatch", () => {
  const edges = [
    { from: "a", to: "b", kind: "order" },
    { from: "a", to: "b", kind: "order" },
    { from: "b", to: "c", kind: "order" },
    { from: "x", to: "y", kind: "order" },
  ];
  const steps = [
    { id: "a", status: "succeeded" },
    { id: "b", status: "failed" },
  ];

  it("passes without gates", async () => {
    await guardPlanWorkDispatch(undefined, activeOf({ edges, steps }), "c");
    expect(gateMocks.verify).not.toHaveBeenCalled();
  });

  it("verifies succeeded gated predecessors", async () => {
    gatedStep(["a", "b"]);
    await guardPlanWorkDispatch(gate, activeOf({ edges, steps }), "c");
    expect(gateMocks.verify).toHaveBeenCalledTimes(1);
    expect(gateMocks.verify).toHaveBeenCalledWith("run", "a", "user");
  });

  it("fails without a gate for a gated predecessor", async () => {
    gatedStep(["a"]);
    await expect(
      guardPlanWorkDispatch(undefined, activeOf({ edges, steps }), "c"),
    ).rejects.toThrow(AgentError);
  });

  it("runs the preflight of a gated own step", async () => {
    gatedStep(["c"]);
    const active = activeOf({ edges, steps });
    await guardPlanWorkDispatch(gate, active, "c");
    expect(gateMocks.preflight).toHaveBeenCalledWith(
      "user",
      active.snapshot,
      "c",
    );
    await expect(guardPlanWorkDispatch(undefined, active, "c")).rejects.toThrow(
      AgentError,
    );
  });
});

describe("settlePlanWorkResult", () => {
  it("returns the result of non-gated or non-agent nodes", async () => {
    const result = { status: "succeeded" } as const;
    expect(
      await settlePlanWorkResult(
        gate,
        activeOf(),
        nodeOf({ type: "script" }),
        result,
      ),
    ).toBe(result);
    expect(
      await settlePlanWorkResult(gate, activeOf(), nodeOf({}), result),
    ).toBe(result);
  });

  it("settles a gated node through the gate", async () => {
    gateMocks.settle.mockResolvedValue({ status: "failed" });
    const node = nodeOf({ completionGate: true });
    await expect(
      settlePlanWorkResult(gate, activeOf(), node, { status: "succeeded" }),
    ).resolves.toEqual({ status: "failed" });
    expect(gateMocks.settle).toHaveBeenCalledWith(
      "run",
      "n",
      { status: "succeeded" },
      "user",
    );
    await expect(
      settlePlanWorkResult(undefined, activeOf(), node, {}),
    ).rejects.toThrow(AgentError);
  });
});

describe("completedPlanWorkCheckpoint", () => {
  it("ignores results that did not succeed", () => {
    expect(
      completedPlanWorkCheckpoint(activeOf(), nodeOf({}), { status: "failed" }),
    ).toBeUndefined();
  });

  it("keeps the first checkpoint of a restarted node", () => {
    const active = activeOf({ steps: [{ id: "n", activation: 2 }] });
    expect(
      completedPlanWorkCheckpoint(active, nodeOf({}), { status: "succeeded" }),
    ).toBeUndefined();
  });

  it("checkpoints a local success", () => {
    const active = activeOf({ steps: [{ id: "n" }] });
    expect(
      completedPlanWorkCheckpoint(active, nodeOf({}), { status: "succeeded" }),
    ).toBe("checkpoint");
    expect(createPlanCheckpoint).toHaveBeenCalled();
    expect(
      completedPlanWorkCheckpoint(activeOf(), nodeOf({}), {
        status: "succeeded",
      }),
    ).toBe("checkpoint");
  });

  it("checkpoints remote gated or CLI agent nodes only", () => {
    const changes = cast<never>({ status: "succeeded", remote: {} });
    const cli = [{ step: { id: "n" }, command: { program: { kind: "cli" } } }];
    const other = [{ step: { id: "n" }, command: { program: { kind: "x" } } }];
    const steps = [{ id: "n" }];
    expect(
      completedPlanWorkCheckpoint(
        activeOf({ steps, remoteSteps: cli }),
        nodeOf({}),
        changes,
      ),
    ).toBe("runner-checkpoint");
    expect(
      completedPlanWorkCheckpoint(
        activeOf({ steps, remoteSteps: other }),
        nodeOf({ completionGate: true }),
        changes,
      ),
    ).toBe("runner-checkpoint");
    expect(
      completedPlanWorkCheckpoint(
        activeOf({ steps, remoteSteps: other }),
        nodeOf({}),
        changes,
      ),
    ).toBeUndefined();
    expect(
      completedPlanWorkCheckpoint(
        activeOf({ steps, remoteSteps: cli }),
        nodeOf({ type: "script" }),
        changes,
      ),
    ).toBeUndefined();
    expect(
      completedPlanWorkCheckpoint(activeOf({ steps }), nodeOf({}), changes),
    ).toBeUndefined();
    expect(runnerPlanCheckpoint).toHaveBeenCalledTimes(2);
  });

  it("fails when the finished step view is missing", () => {
    const cli = [{ step: { id: "n" }, command: { program: { kind: "cli" } } }];
    expect(() =>
      completedPlanWorkCheckpoint(
        activeOf({ remoteSteps: cli }),
        nodeOf({}),
        cast<never>({ status: "succeeded", remote: {} }),
      ),
    ).toThrow(AgentError);
  });
});
