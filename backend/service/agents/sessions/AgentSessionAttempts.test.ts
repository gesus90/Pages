import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { planSwarmSessionEntries } from "@/definition/AgentPlanSwarmSession";

import {
  attemptIdOf,
  describeSessionModel,
  isOpenCodeRunner,
  listSessionAttempts,
  requireSessionAttempt,
  sessionStart,
} from "./AgentSessionAttempts";

import type { AgentPlanRun, AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { AgentSessionReportedValue } from "@/definition/AgentSessionJournal";
import type { AgentSessionNode } from "./AgentSessionAttempts";
import type { AgentSessionAttemptRecord } from "./AgentSessionStore";

vi.mock("@/definition/AgentPlanSwarmSession", () => ({
  planSwarmSessionEntries: vi.fn(),
}));

function sessionRecord(
  overrides: Partial<AgentPlanSessionRecord> = {},
): AgentPlanSessionRecord {
  return {
    runner: "codex_cli",
    mode: "interactive",
    instanceId: "instance",
    attemptId: "attempt",
    sessionId: null,
    processId: null,
    startedAt: "started",
    turnEndedAt: "turn-ended",
    endedAt: null,
    exit: null,
    closeout: "pending",
    leftoverProcesses: null,
    resultCode: null,
    requested: {
      runner: "codex_cli",
      connectionId: "connection",
      connectionName: "",
      model: "requested-model",
      reasoningEffort: "high",
      options: null,
      unattended: "",
      mcp: true,
      directory: "/work",
    },
    effective: null,
    definition: null,
    contract: null,
    acceptance: null,
    events: [],
    ...overrides,
  };
}

function stepOf(
  id: string,
  session: AgentPlanSessionRecord | undefined,
): AgentPlanStepResult {
  return { id, session } as unknown as AgentPlanStepResult;
}

function runOf(
  steps: readonly AgentPlanStepResult[],
  loopNodes: readonly AgentPlanStepResult[] = [],
): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    userId: "user",
    steps,
    loops: [{ iterations: [{ nodes: loopNodes }] }],
  } as unknown as AgentPlanRun;
}

const UNKNOWN: AgentSessionReportedValue = {
  value: null,
  source: null,
  reportedAt: null,
};

beforeEach(() => {
  vi.mocked(planSwarmSessionEntries).mockReset();
  vi.mocked(planSwarmSessionEntries).mockReturnValue([]);
});

describe("attemptIdOf", () => {
  it("uses the stored attempt ID", () => {
    expect(attemptIdOf(sessionRecord(), "node")).toEqual({
      attemptId: "attempt",
      isLegacy: false,
    });
  });

  it("derives the ID of an older record from instance and node", () => {
    expect(
      attemptIdOf(sessionRecord({ attemptId: undefined }), "node"),
    ).toEqual({ attemptId: "instance:node", isLegacy: true });
  });
});

describe("sessionStart", () => {
  function nodeOf(
    record: AgentPlanSessionRecord | null,
    step: AgentSessionNode["step"],
  ): AgentSessionNode {
    return { run: { id: "run", planId: "plan", userId: "user" }, step, record };
  }

  it("starts from the record of a CLI node", () => {
    const start = sessionStart(
      nodeOf(sessionRecord(), {
        step: { id: "node", agentId: "agent", personalAgentId: "personal" },
        groupId: "group",
      }),
      "process",
    );

    expect(start).toEqual({
      key: {
        planId: "plan",
        runId: "run",
        stepId: "node",
        attemptId: "attempt",
      },
      userId: "user",
      provider: "codex_cli",
      connectionId: "connection",
      requestedModel: "requested-model",
      instanceId: "process",
      groupId: "group",
      directory: "/work",
      agentId: "personal",
    });
  });

  it("falls back to the agent and to no group", () => {
    const start = sessionStart(
      nodeOf(sessionRecord(), {
        step: { id: "node", agentId: "agent", personalAgentId: null },
      }),
      "process",
    );

    expect(start).toMatchObject({ agentId: "agent", groupId: null });
  });

  it("returns nothing without a record, an attempt ID or for an API node", () => {
    const step = { step: { id: "node" } };

    expect(sessionStart(nodeOf(null, step), "process")).toBeNull();
    expect(
      sessionStart(
        nodeOf(sessionRecord({ attemptId: undefined }), step),
        "process",
      ),
    ).toBeNull();
    expect(
      sessionStart(nodeOf(sessionRecord({ runner: "api" }), step), "process"),
    ).toBeNull();
  });
});

describe("listSessionAttempts", () => {
  it("lists CLI nodes of the run and of its loops", () => {
    const direct = stepOf("direct", sessionRecord());
    const legacy = stepOf(
      "legacy",
      sessionRecord({ attemptId: undefined, instanceId: "old" }),
    );
    const iteration = stepOf("iteration", sessionRecord({ attemptId: "loop" }));

    const attempts = listSessionAttempts(runOf([direct, legacy], [iteration]));

    expect(
      attempts.map((attempt) => [
        attempt.key.stepId,
        attempt.key.attemptId,
        attempt.isLegacy,
      ]),
    ).toEqual([
      ["direct", "attempt", false],
      ["legacy", "old:legacy", true],
      ["iteration", "loop", false],
    ]);
    expect(attempts[0]).toMatchObject({
      step: direct,
      key: { planId: "plan", runId: "run" },
    });
  });

  it("lists the sessions of a swarm node that started", () => {
    const swarm = stepOf("swarm", undefined);
    const apiNode = stepOf("api", sessionRecord({ runner: "api" }));
    const swarmHelper = stepOf(
      "swarm::H1",
      sessionRecord({ attemptId: "helper" }),
    );
    const idle = stepOf("swarm::H2", undefined);
    vi.mocked(planSwarmSessionEntries).mockImplementation((node) =>
      node === swarm
        ? [
            {
              role: "worker",
              workerId: "H1",
              stepId: "swarm::H1",
              status: "running",
              provider: "codex_cli",
              model: "m",
              reason: null,
              step: swarmHelper,
            },
            {
              role: "worker",
              workerId: "H2",
              stepId: "swarm::H2",
              status: "waiting",
              provider: "codex_cli",
              model: "m",
              reason: null,
              step: idle,
            },
          ]
        : [],
    );

    const attempts = listSessionAttempts(runOf([swarm, apiNode]));

    expect(attempts).toEqual([
      {
        key: {
          planId: "plan",
          runId: "run",
          stepId: "swarm::H1",
          attemptId: "helper",
        },
        step: swarmHelper,
        record: swarmHelper.session,
        isLegacy: false,
      },
    ]);
  });
});

describe("requireSessionAttempt", () => {
  const run = runOf([stepOf("node", sessionRecord())]);
  const key = {
    planId: "plan",
    runId: "run",
    stepId: "node",
    attemptId: "attempt",
  };

  it("finds the attempt a key names", () => {
    expect(requireSessionAttempt(run, key).key).toEqual(key);
  });

  it.each([
    { label: "run", change: { runId: "other" } },
    { label: "plan", change: { planId: "other" } },
    { label: "node", change: { stepId: "other" } },
    { label: "attempt", change: { attemptId: "other" } },
  ])("denies a key of another $label", ({ change }) => {
    expect(() => requireSessionAttempt(run, { ...key, ...change })).toThrow(
      new AgentError("plan_access_denied"),
    );
  });
});

describe("isOpenCodeRunner", () => {
  it.each([
    ["opencode", true],
    ["openrouter", true],
    ["zai", true],
    ["codex_cli", false],
  ])("%s -> %s", (runner, expected) => {
    expect(isOpenCodeRunner(runner)).toBe(expected);
  });
});

describe("describeSessionModel", () => {
  function attemptRecord(
    confirmedModel: AgentSessionReportedValue,
    confirmedReasoning: AgentSessionReportedValue,
  ): AgentSessionAttemptRecord {
    return {
      key: { planId: "p", runId: "r", stepId: "s", attemptId: "a" },
      userId: "user",
      provider: "codex_cli",
      instanceId: "instance",
      groupId: null,
      state: "idle",
      context: {
        contextUsed: null,
        contextLimit: null,
        percent: null,
        source: null,
        reportedAt: null,
      },
      confirmedModel,
      confirmedReasoning,
      workspace: null,
      updatedAt: "now",
    };
  }

  it("keeps requested values from the plan", () => {
    const report = describeSessionModel(sessionRecord(), null);

    expect(report.requestedModel).toEqual({
      value: "requested-model",
      source: "plan",
      reportedAt: "started",
    });
    expect(report.requestedReasoning).toEqual({
      value: "high",
      source: "plan",
      reportedAt: "started",
    });
    expect(report.confirmedModel).toEqual(UNKNOWN);
    expect(report.confirmedReasoning).toEqual(UNKNOWN);
  });

  it("prefers what the adapter confirmed", () => {
    const model: AgentSessionReportedValue = {
      value: "confirmed",
      source: "acp_config_option",
      reportedAt: "t1",
    };
    const reasoning: AgentSessionReportedValue = {
      value: "low",
      source: "acp_usage_report",
      reportedAt: "t2",
    };

    const report = describeSessionModel(
      sessionRecord({ effective: { model: "legacy" } }),
      attemptRecord(model, reasoning),
    );

    expect(report.confirmedModel).toBe(model);
    expect(report.confirmedReasoning).toBe(reasoning);
  });

  it("falls back to the legacy record when the attempt confirmed nothing", () => {
    const report = describeSessionModel(
      sessionRecord({ effective: { model: "legacy", reasoningEffort: "max" } }),
      attemptRecord(UNKNOWN, UNKNOWN),
    );

    expect(report.confirmedModel).toEqual({
      value: "legacy",
      source: "acp_config_option",
      reportedAt: "turn-ended",
    });
    expect(report.confirmedReasoning.value).toBe("max");
  });

  it("marks a legacy value of an OpenCode runner as an adapter selector", () => {
    const report = describeSessionModel(
      sessionRecord({
        runner: "opencode",
        effective: { model: "legacy", reasoningEffort: "default" },
      }),
      null,
    );

    expect(report.confirmedModel.source).toBe("adapter_selector");
    expect(report.confirmedReasoning).toEqual(UNKNOWN);
  });
});
