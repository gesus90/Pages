import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanRemoteSettlement } from "./AgentPlanRemoteSettlement";
import {
  completedGatedRemote,
  settleRemoteAcceptance,
} from "./AgentPlanRemoteAcceptance";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { RemotePlanStep } from "./AgentPlanRemoteExecution";

vi.mock("./AgentPlanRemoteAcceptance", () => ({
  completedGatedRemote: vi.fn(),
  settleRemoteAcceptance: vi.fn(),
}));

const run = { id: "run", userId: "u", planId: "p" } as unknown as AgentPlanRun;
const remote = { step: { id: "s1" } } as unknown as RemotePlanStep;

describe("AgentPlanRemoteSettlement", () => {
  beforeEach(() => {
    vi.mocked(completedGatedRemote).mockReset();
    vi.mocked(completedGatedRemote).mockImplementation((_, result) => result);
    vi.mocked(settleRemoteAcceptance).mockReset();
    vi.mocked(settleRemoteAcceptance).mockResolvedValue({
      status: "succeeded",
    });
  });

  it("settles the stored step with its closed report", async () => {
    const stored = { id: "s1", status: "failed" };
    const close = vi.fn().mockResolvedValue({ report: 1 });
    const settlement = new AgentPlanRemoteSettlement({
      runs: { find: vi.fn().mockResolvedValue({ steps: [stored] }) },
      access: { require: vi.fn().mockResolvedValue({ projectId: "proj" }) },
      stepReports: { close },
    });
    await expect(settlement.settle(run, remote, {}, "a1")).resolves.toEqual({
      status: "succeeded",
    });
    expect(close).toHaveBeenCalledWith({
      runId: "run",
      sessionScopeId: "s1",
      attemptId: "a1",
    });
    const input = vi.mocked(settleRemoteAcceptance).mock.calls[0]?.[0];
    expect(input?.result).toBe(stored);
    expect(input?.stepReport).toEqual({ report: 1 });
    await expect(input?.projectId()).resolves.toBe("proj");
  });

  it("falls back to the given result without a stored run or reports", async () => {
    const result = { status: "running" } as const;
    const settlement = new AgentPlanRemoteSettlement({
      runs: { find: vi.fn().mockResolvedValue(null) },
      access: { require: vi.fn() },
    });
    await settlement.settle(run, remote, result, "a1");
    const input = vi.mocked(settleRemoteAcceptance).mock.calls[0]?.[0];
    expect(input?.result).toBe(result);
    expect(input?.stepReport).toBeNull();
  });

  it("falls back to the result when the stored run lacks the step", async () => {
    const result = { status: "running" } as const;
    const settlement = new AgentPlanRemoteSettlement({
      runs: { find: vi.fn().mockResolvedValue({ steps: [] }) },
      access: { require: vi.fn() },
    });
    await settlement.settle(run, remote, result, "a1");
    expect(vi.mocked(settleRemoteAcceptance).mock.calls[0]?.[0].result).toBe(
      result,
    );
  });
});
