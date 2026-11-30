import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanContract } from "@/backend/agents/AgentPlanSessionInput";
import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";

import {
  completedGatedRemote,
  remoteAcceptanceContract,
  remoteAssessmentTerms,
  requiresRemoteAcceptance,
  settleRemoteAcceptance,
} from "./AgentPlanRemoteAcceptance";
import { remotePlanContract } from "./AgentPlanRemoteCommand";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

const assess = vi.hoisted(() => vi.fn());

vi.mock("@/backend/agents/AgentPlanSessionInput", () => ({
  readPlanContract: vi.fn(),
}));
vi.mock("@/backend/agents/AgentPlanContentDigest", () => ({
  planContentDigest: vi.fn((value: unknown) => JSON.stringify(value)),
}));
vi.mock("./AgentPlanAcceptance", () => ({
  planStepOutput: vi.fn((output: string) => `out:${output}`),
}));
vi.mock("./AgentPlanRemoteCommand", () => ({
  remotePlanContract: vi.fn(() => ({ c: "remote" })),
}));
vi.mock("./AgentPlanSessionAccess", () => ({
  planSessionReach: vi.fn(() => "write"),
}));
vi.mock("./AgentPlanStepAssessment", () => ({
  AgentPlanStepAssessment: class {
    public assess = assess;
  },
}));

function remoteOf(overrides: object = {}, program: object = {}): never {
  return double({
    step: {
      type: "agent",
      instruction: "do",
      configuration: { template: { run: undefined } },
      completionGate: false,
    },
    command: {
      program: { kind: "cli", route: { tool: "claude" }, ...program },
    },
    acceptanceContract: { c: 1 },
    ...overrides,
  });
}

function resultOf(overrides: object = {}): never {
  return double({
    status: "succeeded",
    output: "answer",
    remote: { closeout: "confirmed" },
    session: { contract: { c: 1 }, resultCode: 0 },
    ...overrides,
  });
}

const tasks = double({});

function input(
  overrides: object = {},
): Parameters<typeof settleRemoteAcceptance>[0] {
  return double({
    remote: remoteOf(),
    run: { userId: "u" },
    result: resultOf(),
    tasks,
    projectId: async () => "project",
    ...overrides,
  });
}

beforeEach(() => {
  vi.mocked(readPlanContract)
    .mockReset()
    .mockReturnValue(double({ c: 1 }));
  assess.mockReset();
});

describe("requiresRemoteAcceptance", () => {
  it("applies to CLI agents only", () => {
    expect(requiresRemoteAcceptance(remoteOf())).toBe(true);
    expect(requiresRemoteAcceptance(remoteOf({}, { kind: "api" }))).toBe(false);
    expect(
      requiresRemoteAcceptance(remoteOf({ step: { type: "script" } })),
    ).toBe(false);
  });
});

describe("remoteAssessmentTerms", () => {
  it("combines the terms with the contract", () => {
    expect(remoteAssessmentTerms(remoteOf())).toMatchObject({
      instruction: "do",
      reach: "write",
      contract: { c: 1 },
    });
  });

  it("is null without agent, configuration, tool or contract", () => {
    expect(
      remoteAssessmentTerms(remoteOf({ step: { type: "script" } })),
    ).toBeNull();
    expect(
      remoteAssessmentTerms(remoteOf({ step: { type: "agent" } })),
    ).toBeNull();
    expect(remoteAssessmentTerms(remoteOf({}, { kind: "api" }))).toBeNull();
    expect(remoteAssessmentTerms(remoteOf({}, { route: {} }))).toBeNull();
    vi.mocked(readPlanContract).mockReturnValue(undefined as never);
    expect(remoteAssessmentTerms(remoteOf())).toBeNull();
  });
});

describe("settleRemoteAcceptance", () => {
  it("passes through results that need no assessment", async () => {
    const api = input({ remote: remoteOf({}, { kind: "api" }) });
    expect(await settleRemoteAcceptance(api)).toBe(api.result);
    const failed = input({ result: resultOf({ status: "failed" }) });
    expect(await settleRemoteAcceptance(failed)).toBe(failed.result);
  });

  it.each([
    [{ tasks: undefined }],
    [{ result: resultOf({ session: undefined }) }],
    [{ result: resultOf({ session: { resultCode: 0 } }) }],
    [{ result: resultOf({ remote: { closeout: "failed" } }) }],
  ])("fails without evidence %#", async (overrides) => {
    const settled = await settleRemoteAcceptance(input(overrides));
    expect(settled).toMatchObject({
      status: "failed",
      error: "plan_acceptance_unavailable",
    });
  });

  it("clears the acceptance of a failed session", async () => {
    const settled = await settleRemoteAcceptance(input({ tasks: undefined }));
    expect(settled.session).toMatchObject({ resultCode: -1, acceptance: null });
  });

  it("fails an agent without configuration", async () => {
    const remote = remoteOf({ step: { type: "agent" } });
    const settled = await settleRemoteAcceptance(input({ remote }));
    expect(settled.error).toBe("plan_acceptance_unavailable");
  });

  it("fails a changed or missing contract", async () => {
    vi.mocked(readPlanContract).mockReturnValue(double({ c: 2 }));
    expect(await settleRemoteAcceptance(input())).toMatchObject({
      error: "plan_acceptance_contract_unavailable",
    });
    vi.mocked(readPlanContract).mockReturnValue(undefined as never);
    expect(await settleRemoteAcceptance(input())).toMatchObject({
      error: "plan_acceptance_contract_unavailable",
    });
    expect(planContentDigest).toHaveBeenCalled();
  });

  it("fails when the agent terms are unavailable", async () => {
    const remote = remoteOf({}, { route: {} });
    expect(await settleRemoteAcceptance(input({ remote }))).toMatchObject({
      error: "plan_acceptance_unavailable",
    });
  });

  it("accepts a report", async () => {
    assess.mockResolvedValue({
      acceptance: { verdict: "accepted" },
      contract: { c: "assessed" },
    });
    const settled = await settleRemoteAcceptance(
      input({ stepReport: { r: 1 } }),
    );
    expect(settled).toMatchObject({
      status: "succeeded",
      error: null,
      output: "out:answer",
      session: { resultCode: 0, contract: { c: "assessed" } },
    });
    expect(assess).toHaveBeenCalledWith(
      expect.anything(),
      "answer",
      { userId: "u", projectId: "project", provider: "claude_code" },
      { r: 1 },
    );
  });

  it("rejects a report and defaults a missing output and report", async () => {
    assess.mockResolvedValue({
      acceptance: { verdict: "rejected" },
      contract: { c: "assessed" },
    });
    const settled = await settleRemoteAcceptance(
      input({ result: resultOf({ output: undefined }) }),
    );
    expect(settled).toMatchObject({
      status: "failed",
      error: "plan_acceptance_failed",
      output: "out:",
      session: { resultCode: -1 },
    });
    expect(assess).toHaveBeenCalledWith(
      expect.anything(),
      "",
      expect.anything(),
      null,
    );
  });

  it("fails when the assessment throws", async () => {
    assess.mockRejectedValue(new Error("x"));
    expect(await settleRemoteAcceptance(input())).toMatchObject({
      error: "plan_acceptance_unavailable",
    });
  });
});

describe("completedGatedRemote", () => {
  const running = double({
    status: "running",
    remote: { status: "completed" },
    session: { resultCode: -1 },
  });

  it("completes a gated running remote", () => {
    expect(completedGatedRemote(remoteOf(), running)).toMatchObject({
      status: "succeeded",
      session: { resultCode: 0 },
    });
    const gated = remoteOf({
      step: { type: "agent", completionGate: true },
      command: { program: { kind: "api" } },
    });
    const withoutSession = completedGatedRemote(
      gated,
      double({
        status: "running",
        remote: { status: "completed" },
      }),
    );
    expect(withoutSession).toEqual({
      status: "succeeded",
      remote: { status: "completed" },
    });
  });

  it.each([
    [remoteOf({ step: { type: "script" } }), running],
    [remoteOf({}, { kind: "api" }), running],
    [remoteOf(), { status: "succeeded", remote: { status: "completed" } }],
    [remoteOf(), { status: "running", remote: { status: "pending" } }],
    [remoteOf(), { status: "running" }],
  ])("keeps other steps unchanged %#", (remote, step) => {
    expect(completedGatedRemote(remote, step as never)).toBe(step);
  });
});

describe("remoteAcceptanceContract", () => {
  it("builds a contract for CLI commands only", () => {
    expect(
      remoteAcceptanceContract(
        double({}),
        double({ program: { kind: "cli" } }),
        [],
      ),
    ).toEqual({ c: "remote" });
    expect(remotePlanContract).toHaveBeenCalled();
    expect(
      remoteAcceptanceContract(
        double({}),
        double({ program: { kind: "api" } }),
        [],
      ),
    ).toBeUndefined();
  });
});
