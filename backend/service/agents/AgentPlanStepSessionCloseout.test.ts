import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { AgentProviderError } from "@/backend/error/AgentProviderError";

import { closePlanSession } from "./AgentPlanSessionCloseout";
import { failureCloseout, planNodeFailureResult } from "./AgentPlanStepFailure";
import {
  closePlanSessionGroups,
  closePlanStepSession,
  failPlanStepNode,
  retirePlanStepGroup,
} from "./AgentPlanStepSessionCloseout";

import type { StepSessionCloseoutTarget } from "./AgentPlanStepSessionCloseout";
import type { NodeRun } from "./AgentPlanStepContext";

vi.mock("./AgentPlanSessionCloseout", () => ({ closePlanSession: vi.fn() }));
vi.mock("./AgentPlanStepFailure", () => ({
  failureCloseout: vi.fn(),
  planNodeFailureResult: vi.fn(),
}));
vi.mock("@/backend/service/agents/tools/AgentToolSession", () => ({
  agentToolFailureEvents: (...args: [unknown, string[]]) => [
    ...args[1],
    "failed",
  ],
}));

const confirmed = {
  isConfirmed: true,
  containment: "pid_namespace",
  exit: { code: 0, signal: null },
  endedAt: "end",
  leftovers: null,
};
const unconfirmed = { ...confirmed, isConfirmed: false };

function nodeOf(parts: object = {}): NodeRun {
  return {
    run: { id: "run" },
    step: { step: { id: "s1" } },
    record: { events: ["e"] },
    sessionGroup: undefined,
    ...parts,
  } as unknown as NodeRun;
}

function targetOf(parts: object = {}): StepSessionCloseoutTarget {
  return {
    groups: {
      stop: vi.fn().mockResolvedValue([]),
      forget: vi.fn(),
    },
    retained: new Map(),
    groupInputs: new Map(),
    access: { revoke: vi.fn().mockResolvedValue(undefined) },
    sessions: {
      released: vi.fn().mockResolvedValue(undefined),
      abandon: vi.fn().mockResolvedValue(undefined),
    },
    complete: vi.fn().mockResolvedValue(undefined),
    ...parts,
  } as unknown as StepSessionCloseoutTarget;
}

beforeEach(() => {
  vi.mocked(closePlanSession).mockReset();
  vi.mocked(failureCloseout).mockReset().mockReturnValue("failed");
  vi.mocked(planNodeFailureResult).mockReset().mockReturnValue({ id: "r" });
});

describe("closePlanSessionGroups", () => {
  it("closes every retained node and forgets the run", async () => {
    const retained = nodeOf();
    const target = targetOf({
      groups: {
        stop: vi.fn().mockResolvedValue([
          { key: "run/g1", closed: confirmed },
          { key: "run/g2", closed: unconfirmed },
        ]),
        forget: vi.fn(),
      },
      retained: new Map([["run/g1", [retained]]]),
      groupInputs: new Map([
        ["run/g1", Promise.resolve({})],
        ["other/g1", Promise.resolve({})],
      ]),
    });
    await closePlanSessionGroups(target, "run");
    expect(target.groups.forget).toHaveBeenCalledWith("run");
    expect(target.complete).toHaveBeenCalledOnce();
    expect(target.access.revoke).toHaveBeenCalledWith("run", "g1");
    expect(target.access.revoke).toHaveBeenCalledWith("run", "g2");
    expect([...target.groupInputs.keys()]).toEqual(["other/g1"]);
  });

  it("keeps other groups when one group is closed", async () => {
    const target = targetOf({
      sessions: undefined,
      groupInputs: new Map([
        ["run/g1", Promise.resolve({})],
        ["run/g2", Promise.resolve({})],
      ]),
    });
    await closePlanSessionGroups(target, "run", "g1", { abort: true });
    expect(target.groups.stop).toHaveBeenCalledWith("run", "g1", {
      abort: true,
    });
    expect(target.groups.forget).not.toHaveBeenCalled();
    expect([...target.groupInputs.keys()]).toEqual(["run/g2"]);
  });

  it("releases the sessions of retained nodes", async () => {
    const target = targetOf({
      groups: {
        stop: vi.fn().mockResolvedValue([{ key: "run/g1", closed: confirmed }]),
        forget: vi.fn(),
      },
      retained: new Map([["run/g1", [nodeOf()]]]),
    });
    await closePlanSessionGroups(target, "run", "g1");
    expect(target.sessions?.released).toHaveBeenCalledOnce();
  });
});

describe("closePlanStepSession", () => {
  it("closes the session and completes every retained sibling", async () => {
    vi.mocked(closePlanSession).mockResolvedValue({
      closed: confirmed,
    } as unknown as never);
    const target = targetOf({
      retained: new Map([["run/s1", [nodeOf()]]]),
      groupInputs: new Map([["run/s1", Promise.resolve({})]]),
    });
    const closeout = await closePlanStepSession(
      target,
      nodeOf(),
      {} as unknown as never,
    );
    expect(closeout.closed).toBe(confirmed);
    expect(target.complete).toHaveBeenCalledOnce();
    expect(target.retained.size).toBe(0);
    expect(target.groupInputs.size).toBe(0);
    expect(target.access.revoke).toHaveBeenCalledWith("run", "s1");
  });

  it("uses the session group and works without a session service", async () => {
    vi.mocked(closePlanSession).mockResolvedValue({
      closed: confirmed,
    } as unknown as never);
    const target = targetOf({ sessions: undefined });
    await closePlanStepSession(
      target,
      nodeOf({ sessionGroup: "g" }),
      {} as unknown as never,
    );
    expect(target.access.revoke).toHaveBeenCalledWith("run", "g");
    expect(target.complete).not.toHaveBeenCalled();
  });
});

describe("retirePlanStepGroup", () => {
  it("retires the members including the node itself", async () => {
    const node = nodeOf({
      sessionGroup: "g",
      record: { events: [], resultCode: 5 },
    });
    const other = nodeOf({
      sessionGroup: "g",
      record: { events: ["x"], acceptance: { verdict: "accepted" } },
    });
    const failed = nodeOf({ sessionGroup: "g", record: null });
    const target = targetOf({
      retained: new Map([["run/g", [other, failed]]]),
      groupInputs: new Map([["run/g", Promise.resolve({})]]),
    });
    await retirePlanStepGroup(target, node, confirmed as never, "why");
    const calls = vi.mocked(target.complete).mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[0]?.[1]).toMatchObject({
      closeout: "confirmed",
      containment: "pid_namespace",
      resultCode: 0,
      events: ["x", "resource session retired: why"],
    });
    expect(calls[1]?.[1]).toMatchObject({ resultCode: -1 });
    expect(calls[2]?.[1]).toMatchObject({ resultCode: 5 });
    expect(target.retained.size).toBe(0);
    expect(target.groupInputs.size).toBe(0);
  });

  it("keeps the node once and marks an unconfirmed closeout as failed", async () => {
    const node = nodeOf({ sessionGroup: "g" });
    const target = targetOf({
      retained: new Map([["run/g", [node]]]),
      sessions: undefined,
    });
    await retirePlanStepGroup(target, node, unconfirmed as never, "why");
    expect(target.complete).toHaveBeenCalledTimes(1);
    expect(vi.mocked(target.complete).mock.calls[0]?.[1]).toMatchObject({
      closeout: "failed",
      containment: undefined,
      resultCode: -1,
    });
  });

  it("revokes the step access of a node without a session group", async () => {
    const target = targetOf();
    await retirePlanStepGroup(target, nodeOf(), confirmed as never, "why");
    expect(target.access.revoke).toHaveBeenCalledWith("run", "s1");
  });

  it("rejects a record that never accepted", async () => {
    const node = nodeOf({ sessionGroup: "g", record: { events: [] } });
    const target = targetOf();
    await retirePlanStepGroup(target, node, confirmed as never, "why");
    expect(vi.mocked(target.complete).mock.calls[0]?.[1]).toMatchObject({
      resultCode: -1,
    });
  });
});

describe("failPlanStepNode", () => {
  it("aborts the group, records the provider failure and returns the result", async () => {
    const failure = { code: "x" };
    const error = new AgentProviderError(failure as never);
    const target = targetOf({
      groups: {
        stop: vi.fn().mockResolvedValue([{ key: "run/g", closed: confirmed }]),
        forget: vi.fn(),
      },
    });
    const result = await failPlanStepNode(
      target,
      nodeOf({ sessionGroup: "g" }),
      error,
    );
    expect(result).toEqual({ id: "r" });
    expect(target.sessions?.abandon).toHaveBeenCalledWith(
      expect.anything(),
      "failed",
    );
    const changes = vi.mocked(target.complete).mock.calls[0]?.[1];
    expect(changes).toMatchObject({
      providerFailure: error.failure,
      resultCode: -1,
      events: ["e", "failed"],
    });
    expect(failureCloseout).toHaveBeenCalledWith(
      expect.anything(),
      error,
      confirmed,
    );
  });

  it("handles a cancelled node without group, record or session service", async () => {
    const target = targetOf({ sessions: undefined });
    await failPlanStepNode(
      target,
      nodeOf({ record: null }),
      new AgentPlanCancelledError(),
    );
    expect(target.groups.stop).not.toHaveBeenCalled();
    expect(target.complete).not.toHaveBeenCalled();
    const withService = targetOf();
    await failPlanStepNode(
      withService,
      nodeOf(),
      new AgentPlanCancelledError(),
    );
    expect(withService.sessions?.abandon).toHaveBeenCalledWith(
      expect.anything(),
      "cancelled",
    );
    expect(
      vi.mocked(withService.complete).mock.calls[0]?.[1],
    ).not.toHaveProperty("providerFailure");
  });
});
