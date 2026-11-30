import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanTurnReports } from "./AgentPlanTurnReports";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

const assessMock = vi.hoisted(() => vi.fn());
vi.mock("./AgentPlanStepAssessment", () => ({
  AgentPlanStepAssessment: class {
    public assess = assessMock;
  },
}));

function nodeOf(overrides: Record<string, unknown> = {}): never {
  return cast<never>({
    run: { id: "run", userId: "user" },
    step: { step: { id: "step" }, provider: "codex_cli" },
    snapshot: { plan: { projectId: "project" } },
    record: { attemptId: "attempt" },
    sessionGroup: undefined,
    ...overrides,
  });
}

const terms = cast<never>({ kind: "terms" });
const turn = { output: "text", failure: null, errorCode: null };

interface Reports {
  readonly open: ReturnType<typeof vi.fn>;
  readonly close: ReturnType<typeof vi.fn>;
}

function reportsOf(stepReport: unknown = null): Reports {
  return {
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(stepReport),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("open", () => {
  it("opens the slot of the attempt under its scope", async () => {
    const reports = reportsOf();
    const turnReports = new AgentPlanTurnReports(
      cast<never>(reports),
      cast<never>({}),
    );
    await turnReports.open(
      nodeOf(),
      cast<never>({
        input: { agent: { connection: { provider: "codex_cli" } } },
      }),
      terms,
    );
    expect(reports.open).toHaveBeenCalledWith({
      runId: "run",
      sessionScopeId: "step",
      stepId: "step",
      attemptId: "attempt",
      terms: { kind: "terms", projectId: "project", provider: "codex_cli" },
    });
    await turnReports.open(
      nodeOf({ sessionGroup: "group" }),
      cast<never>({
        input: { agent: { connection: { provider: "codex_cli" } } },
      }),
      terms,
    );
    expect(reports.open.mock.calls[1]?.[0].sessionScopeId).toBe("group");
  });

  it("does nothing without an attempt or a report service", async () => {
    const reports = reportsOf();
    await new AgentPlanTurnReports(cast<never>(reports), cast<never>({})).open(
      nodeOf({ record: null }),
      cast<never>({}),
      terms,
    );
    expect(reports.open).not.toHaveBeenCalled();
    await expect(
      new AgentPlanTurnReports(undefined, cast<never>({})).open(
        nodeOf(),
        cast<never>({ input: { agent: { connection: { provider: "x" } } } }),
        terms,
      ),
    ).resolves.toBeUndefined();
  });
});

describe("assess", () => {
  it("assesses a finished turn with its report and progress", async () => {
    assessMock.mockResolvedValue("assessed");
    const reports = reportsOf({ message: "report" });
    const result = await new AgentPlanTurnReports(
      cast<never>(reports),
      cast<never>({}),
    ).assess(nodeOf(), { ...turn, output: " " }, terms);
    expect(result).toEqual({ assessed: "assessed", output: "report" });
    expect(reports.close).toHaveBeenCalledWith({
      runId: "run",
      sessionScopeId: "step",
      attemptId: "attempt",
    });
    expect(assessMock).toHaveBeenCalledWith(
      terms,
      " ",
      {
        userId: "user",
        projectId: "project",
        provider: "codex_cli",
        requiresWorkList: false,
        progress: { runId: "run", stepId: "step", attemptId: "attempt" },
      },
      { message: "report" },
    );
  });

  it("requires a work list for Antigravity with MCP", async () => {
    assessMock.mockResolvedValue(null);
    const antigravity = nodeOf({
      step: { step: { id: "step" }, provider: "antigravity" },
      sessionGroup: "group",
    });
    const reports = reportsOf();
    const turnReports = new AgentPlanTurnReports(
      cast<never>(reports),
      cast<never>({}),
    );
    await turnReports.assess(antigravity, turn, terms, { usesMcp: true });
    expect(assessMock.mock.calls[0]?.[2].requiresWorkList).toBe(true);
    expect(reports.close.mock.calls[0]?.[0].sessionScopeId).toBe("group");
  });

  it("assesses without progress or report service when nothing was opened", async () => {
    assessMock.mockResolvedValue("assessed");
    const result = await new AgentPlanTurnReports(
      undefined,
      cast<never>({}),
    ).assess(nodeOf({ record: null }), turn, terms);
    expect(result.assessed).toBe("assessed");
    expect(assessMock.mock.calls[0]?.[2]).not.toHaveProperty("progress");
    expect(assessMock.mock.calls[0]?.[3]).toBeNull();
  });

  it("skips the assessment of a failed turn", async () => {
    const turnReports = new AgentPlanTurnReports(
      cast<never>(reportsOf()),
      cast<never>({}),
    );
    await expect(
      turnReports.assess(nodeOf(), { ...turn, failure: "x" as never }, terms),
    ).resolves.toEqual({ assessed: null, output: "text" });
    await expect(
      turnReports.assess(nodeOf(), { ...turn, errorCode: "x" as never }, terms),
    ).resolves.toEqual({ assessed: null, output: "text" });
    expect(assessMock).not.toHaveBeenCalled();
  });
});
