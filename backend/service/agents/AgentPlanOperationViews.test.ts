import { beforeEach, describe, expect, it, vi } from "vitest";

import { planStartIssues } from "@/definition/AgentPlanStart";
import { planWarnings } from "@/definition/AgentPlanWarnings";

import {
  agentEntry,
  errorFields,
  hasReport,
  planDetail,
  planState,
  planSummary,
  runSummary,
  starterOf,
} from "./AgentPlanOperationViews";
import { classifyAgentRunError } from "./diagnosis/AgentRunErrorClassifier";
import {
  extractRunFailures,
  summarizeRunFailure,
} from "./diagnosis/RunFailures";

import type {
  AgentPlanSources,
  AgentPlanStepResult,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentProfileDirectory } from "@/definition/AgentProfile";

vi.mock("@/definition/AgentPlanStart", () => ({ planStartIssues: vi.fn() }));
vi.mock("@/definition/AgentPlanWarnings", () => ({ planWarnings: vi.fn() }));
vi.mock("@/definition/AgentPlanConfiguration", () => ({
  copyPlanConfiguration: () => "copied",
}));
vi.mock("@/definition/AgentPlanScriptReport", () => ({
  scriptAssessmentVerdict: (report: unknown) => (report ? "script" : null),
}));
vi.mock("@/definition/AgentSessionJournal", () => ({
  sessionAttemptId: (session: { attempt?: string }) => session.attempt,
}));
vi.mock("./diagnosis/AgentRunErrorClassifier", () => ({
  classifyAgentRunError: vi.fn(),
}));
vi.mock("./diagnosis/RunFailures", () => ({
  extractRunFailures: vi.fn(),
  summarizeRunFailure: vi.fn(),
}));
vi.mock("./PageAgentOperationDefinition", () => ({
  sharingEntry: () => ({ scope: "restricted" }),
}));

type Parts = Record<string, unknown>;

const directory = {
  persons: [{ id: "u1", name: "User" }],
  departments: [{ id: "d1", name: "Dept" }],
  groups: [{ id: "g1", name: "Group" }],
} as unknown as AgentProfileDirectory;

function planOf(parts: Parts = {}): AgentPlanView {
  return {
    id: "p",
    name: "Plan",
    projectId: "pr",
    projectName: "Project",
    workspaceId: "w",
    ownerId: "o",
    canEdit: true,
    revision: 2,
    nodes: [],
    edges: [],
    globals: [],
    usage: "shared",
    departmentId: "d1",
    ...parts,
  } as unknown as AgentPlanView;
}

function stepOf(parts: Parts = {}): AgentPlanStepResult {
  return {
    id: "s",
    name: "Step",
    status: "succeeded",
    isBlocked: false,
    output: null,
    error: null,
    ...parts,
  } as unknown as AgentPlanStepResult;
}

const entry = (parts: Parts = {}): never =>
  ({
    id: "r1",
    startedAt: "t",
    status: "succeeded",
    userId: "u1",
    ...parts,
  }) as unknown as never;

beforeEach(() => {
  vi.mocked(planStartIssues).mockReset().mockReturnValue([]);
  vi.mocked(planWarnings).mockReset().mockReturnValue([]);
  vi.mocked(classifyAgentRunError)
    .mockReset()
    .mockReturnValue({
      errorClass: "c",
      errorCode: "k",
      errorHint: "h",
    } as unknown as never);
  vi.mocked(extractRunFailures).mockReset().mockReturnValue([]);
  vi.mocked(summarizeRunFailure).mockReset().mockReturnValue(null);
});

describe("run summaries", () => {
  it("names the starter or falls back to the user identifier", () => {
    const named = runSummary(planOf(), entry(), {
      id: "x",
      displayName: "X",
    });
    expect(named.startedBy).toEqual({ id: "x", displayName: "X" });
    expect(runSummary(planOf(), entry()).startedBy).toEqual({
      id: "u1",
      displayName: "u1",
    });
    expect(
      runSummary(planOf(), {
        id: "r",
        startedAt: "t",
        status: "failed",
      } as unknown as never).startedBy,
    ).toEqual({
      id: "",
      displayName: "",
    });
    const starters = new Map([["u1", { id: "u1", displayName: "One" }]]);
    expect(starterOf(starters, entry())).toEqual({
      id: "u1",
      displayName: "One",
    });
    expect(starterOf(new Map(), entry())).toEqual({
      id: "u1",
      displayName: "u1",
    });
  });

  it("classifies an error only when there is one", () => {
    expect(errorFields(null)).toEqual({});
    expect(errorFields("boom")).toEqual({
      errorClass: "c",
      errorCode: "k",
      errorHint: "h",
    });
  });

  it("derives the state from the active run and the latest run", () => {
    const active = entry({ id: "a", status: "running" });
    const old = entry({ id: "b" });
    expect(planState(planOf(), [active, old], new Map())).toMatchObject({
      state: "running",
      runCount: 2,
      latestRun: { runId: "a" },
    });
    expect(planState(planOf(), [old], new Map())).toMatchObject({
      state: "idle",
      latestRun: { runId: "b" },
    });
    expect(planState(planOf(), [], new Map())).toEqual({
      state: "idle",
      latestRun: null,
      runCount: 0,
    });
  });
});

describe("planSummary", () => {
  it("describes a plan of a department without graph", () => {
    const summary = planSummary(
      planOf({
        scheduledDeletionAt: "later",
        oneShot: true,
        rights: { isAdminAccess: true, canRun: false },
        teams: [
          {
            kind: "group",
            targetId: "g1",
            canRead: true,
            canEdit: false,
            canRun: true,
          },
          {
            kind: "department",
            targetId: "zz",
            canRead: true,
            canEdit: true,
            canRun: false,
          },
          {
            kind: "user",
            targetId: "u1",
            canRead: true,
            canEdit: false,
            canRun: false,
          },
        ],
      }),
      directory,
      [],
      new Map(),
    );
    expect(summary).toMatchObject({
      canRun: false,
      adminAccess: true,
      oneShot: true,
      scheduledDeletionAt: "later",
      team: { id: "d1", name: "Dept" },
      sharing: { scope: "global" },
      nodeCount: 0,
    });
    expect(summary.teams.map((team) => team.name)).toEqual([
      "Group",
      "zz",
      "User",
    ]);
  });

  it("reads private plans, explicit sharing and missing departments", () => {
    const base = (parts: Parts): ReturnType<typeof planSummary> =>
      planSummary(planOf(parts), directory, [], new Map());
    expect(base({ usage: "private", sharing: {} }).sharing.scope).toBe(
      "private",
    );
    expect(base({ sharing: {} }).sharing).toEqual({ scope: "restricted" });
    const plain = base({ departmentId: "none", sharing: undefined });
    expect(plain).toMatchObject({
      team: null,
      adminAccess: false,
      oneShot: false,
    });
    expect(plain).not.toHaveProperty("scheduledDeletionAt");
  });
});

const sources = {
  agents: [{ id: "ag", name: "Agent source" }],
  tasks: [{ id: "tk", key: "K-1", title: "Task" }],
} as unknown as AgentPlanSources;

describe("planDetail", () => {
  const nodes = (): Parts[] => [
    { type: "group", name: "G" },
    { type: "parameter", name: "P" },
    { type: "variable", name: "V" },
    { type: "decision" },
    { type: "decision", name: "D" },
    { type: "swarm" },
    { type: "swarm", name: "S" },
    { type: "start", name: " " },
    { type: "start", name: "Begin" },
    { type: "start" },
    { type: "signal", signalName: "sig" },
    { type: "signal", name: "Named", signalName: "x" },
    { type: "jump", direction: "in", name: "In" },
    { type: "jump", direction: "out", name: "Out" },
    {
      type: "jump",
      direction: "out",
      target: { planName: "PP", entryName: "EE" },
    },
    { type: "jump", direction: "out" },
    { type: "agent", configuration: { name: "Configured" } },
    { type: "agent", agentId: "ag" },
    { type: "agent", agentId: "none" },
    { type: "task", taskId: "tk" },
    { type: "task", taskId: "none" },
    { type: "end" },
  ];

  it("labels every kind of node", () => {
    const detail = planDetail(
      planOf({
        nodes: nodes(),
        edges: [{ from: "a", to: "b" }],
        executionTarget: "t",
      }),
      { directory, sources, entries: [], starters: new Map() },
    );
    expect(detail.nodes.map((node) => node.label)).toEqual([
      "G",
      "P",
      "V",
      "Decision",
      "D",
      "Swarm",
      "S",
      "Start",
      "Begin",
      "Start",
      "sig",
      "Named",
      "In",
      "Out",
      "PP · EE",
      "Jump",
      "Configured",
      "Agent source",
      "",
      "K-1 · Task",
      "",
      "End",
    ]);
    expect(detail.edges).toEqual([{ from: "a", to: "b" }]);
    expect(detail.executionTarget).toBe("t");
    expect(detail.status).toMatchObject({
      isRunnable: true,
      issues: [],
      warnings: [],
    });
  });
});

describe("planDetail (status)", () => {
  it("reports start issues and warnings and respects the live availability", () => {
    vi.mocked(planStartIssues).mockReturnValue([
      { nodeId: "n", port: "p", reason: "r", asset: "a" },
      { nodeId: "m", port: "q", reason: "s" },
    ] as never);
    vi.mocked(planWarnings).mockReturnValue([
      { nodeId: "n", port: "p", reason: "w" },
    ] as never);
    const detail = planDetail(planOf(), {
      directory,
      sources,
      entries: [],
      starters: new Map(),
    });
    expect(detail.status.isRunnable).toBe(false);
    expect(detail.status.issues).toEqual([
      { nodeId: "n", port: "p", problem: "r", asset: "a" },
      { nodeId: "m", port: "q", problem: "s" },
    ]);
    expect(detail.status.warnings).toEqual([
      { nodeId: "n", port: "p", problem: "w" },
    ]);
    expect(detail.executionTarget).toBeNull();
    const live = planDetail(planOf(), {
      directory,
      sources,
      entries: [],
      starters: new Map(),
      isRunnable: true,
    });
    expect(live.status.isRunnable).toBe(true);
  });
});

describe("agentEntry", () => {
  it("exposes the inputs of an agent without its connection", () => {
    const result = agentEntry({
      id: "a",
      name: "A",
      model: "m",
      availability: { isUsable: true },
      configuration: {
        directoryParameter: "dir",
        parameters: [
          {
            name: "n",
            type: "text",
            description: "d",
            isRequired: true,
            extra: 1,
          },
        ],
      },
    } as unknown as never);
    expect(result).toEqual({
      id: "a",
      name: "A",
      model: "m",
      isUsable: true,
      configuration: "copied",
      directoryParameter: "dir",
      parameters: [
        { name: "n", type: "text", description: "d", isRequired: true },
      ],
    });
  });
});

describe("hasReport", () => {
  it("is true for output, error, skip or a record", () => {
    expect(hasReport(stepOf())).toBe(false);
    expect(hasReport(stepOf({ output: "o" }))).toBe(true);
    expect(hasReport(stepOf({ error: "e" }))).toBe(true);
    expect(hasReport(stepOf({ skipped: true }))).toBe(true);
    expect(hasReport(stepOf({ session: {} }))).toBe(true);
    expect(hasReport(stepOf({ script: {} }))).toBe(true);
  });
});
