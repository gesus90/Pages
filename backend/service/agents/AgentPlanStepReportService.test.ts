import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanStepReportService } from "./AgentPlanStepReportService";

import type { AgentIdentity } from "@/definition/McpAuthorization";

const safeParse = vi.hoisted(() => vi.fn());
const readPlanContract = vi.hoisted(() => vi.fn());
const assess = vi.hoisted(() => vi.fn());

vi.mock("@/backend/agents/AgentPlanSessionInput", () => ({ readPlanContract }));
vi.mock("@/backend/agents/AgentPlanStepReportInput", () => ({
  planStepReportCallSchema: { safeParse },
  readPlanStepReport: (value: object) => ({ read: value }),
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/definition/AgentConnection", () => ({
  historicalRunnerOf: (name: string) => name,
  isAgentProvider: (name: unknown) => name === "claude",
}));
vi.mock("@/definition/McpAuthorization", () => ({
  AGENT_RUN_REACHES: ["project", "plan"],
}));
vi.mock("./AgentPlanOutput", () => ({
  sanitizeArtifactText: (text: string) => text.replaceAll("secret", "***"),
}));
vi.mock("./AgentPlanRetryNotice", () => ({
  describePlanIssue: (issue: string) => `described ${issue}`,
}));
vi.mock("./AgentPlanStepProgressService", () => ({
  WORK_LIST_OBLIGATION_ID: "work_list",
}));
vi.mock("./AgentPlanStepAssessment", () => ({
  AgentPlanStepAssessment: class {
    public readonly assess = assess;
  },
}));

const contract = {
  todos: [{ id: "t1", text: "First" }],
  criteria: [{ id: "c1" }],
};

function termsJson(extra: object = {}): string {
  return JSON.stringify({
    contract: {},
    reach: "project",
    instruction: "do",
    projectId: "proj",
    provider: "claude",
    ...extra,
  });
}

function slotOf(extra: object = {}): object {
  return {
    stepId: "step",
    attemptId: "attempt",
    termsJson: termsJson(),
    reportJson: null,
    ...extra,
  };
}

interface Refusal {
  readonly details: { readonly reason: string; readonly problems: string[] };
}

async function refusalOf(promise: Promise<unknown>): Promise<Refusal> {
  try {
    await promise;
  } catch (error: unknown) {
    return error as Refusal;
  }
  throw new Error("The call was accepted");
}

function identityOf(
  run: object | null = { runId: "run", stepId: "scope" },
): AgentIdentity {
  return { userId: "user", run } as unknown as AgentIdentity;
}

function reportOf(extra: object = {}): object {
  return {
    status: "done",
    message: "a secret",
    todos: [{ id: "t1", status: "done" }],
    criteria: [{ id: "c1", met: true, evidence: "secret proof" }],
    decisions: ["d secret"],
    summary: "s",
    ...extra,
  };
}

interface Fixture {
  readonly service: AgentPlanStepReportService;
  readonly repository: {
    readonly open: ReturnType<typeof vi.fn>;
    readonly close: ReturnType<typeof vi.fn>;
    readonly find: ReturnType<typeof vi.fn>;
    readonly save: ReturnType<typeof vi.fn>;
  };
}

const NO_TASKS: object = {};

function build(): Fixture {
  const repository = {
    open: vi.fn(() => Promise.resolve()),
    close: vi.fn(),
    find: vi.fn(() => Promise.resolve(slotOf())),
    save: vi.fn(() => Promise.resolve(true)),
  };
  const service = new AgentPlanStepReportService(
    repository as never,
    NO_TASKS as never,
  );
  return { service, repository };
}

function accepted(issues: string[] = []): void {
  assess.mockResolvedValue({ contract, acceptance: { issues } });
}

beforeEach(() => {
  safeParse.mockReset().mockImplementation((input: object) => ({
    success: true,
    data: input,
  }));
  readPlanContract.mockReset().mockReturnValue(contract);
  assess.mockReset();
  accepted();
});

describe("AgentPlanStepReportService", () => {
  it("opens a slot with its terms as JSON", async () => {
    const { service, repository } = build();
    const opening: object = { runId: "r", terms: { a: 1 } };
    await service.open(opening as never);
    expect(repository.open).toHaveBeenCalledWith({
      runId: "r",
      termsJson: '{"a":1}',
    });
  });

  it("closes an attempt with and without a stored report", async () => {
    const { service, repository } = build();
    repository.close
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('{"x":1}');
    const slot = { runId: "r", sessionScopeId: "s", attemptId: "a" };
    await expect(service.close(slot)).resolves.toBeNull();
    await expect(service.close(slot)).resolves.toEqual({ read: { x: 1 } });
  });

  it("refuses a caller without a run", async () => {
    const { service } = build();
    await expect(service.report(identityOf(null), {})).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("refuses an invalid call with its problems", async () => {
    const { service } = build();
    safeParse.mockReturnValue({
      success: false,
      error: {
        issues: [
          { path: ["todos", 0], message: "bad" },
          { path: [], message: "worse" },
        ],
      },
    });
    const error = await refusalOf(service.report(identityOf(), undefined));
    expect(error.details).toMatchObject({
      reason: "step_report_invalid",
      problems: ["todos.0: bad", "input: worse"],
    });
    expect(safeParse).toHaveBeenCalledWith({});
  });

  it("refuses a foreign run, a closed slot and a foreign step", async () => {
    const { service, repository } = build();
    await expect(
      service.report(identityOf(), { ...reportOf(), runId: "other" }),
    ).rejects.toMatchObject({ details: { reason: "step_report_foreign" } });
    repository.find.mockResolvedValueOnce(null);
    await expect(
      service.report(identityOf(), { ...reportOf(), runId: "run" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      details: { reason: "step_report_closed" },
    });
    await expect(
      service.report(identityOf(), { ...reportOf(), stepId: "other" }),
    ).rejects.toMatchObject({ details: { reason: "step_report_foreign" } });
  });

  it("stores a valid report, sanitized, and says whether it replaced one", async () => {
    const { service, repository } = build();
    const receipt = await service.report(identityOf(), {
      ...reportOf(),
      stepId: "step",
    });
    expect(receipt).toEqual({
      runId: "run",
      stepId: "step",
      attemptId: "attempt",
      status: "done",
      replaced: false,
    });
    const saved = JSON.parse(String(repository.save.mock.calls[0][1])) as {
      message: string;
      criteria: { evidence: string }[];
    };
    expect(saved.message).toBe("a ***");
    expect(saved.criteria[0].evidence).toBe("*** proof");
    repository.find.mockResolvedValue(slotOf({ reportJson: "{}" }));
    expect((await service.report(identityOf(), reportOf())).replaced).toBe(
      true,
    );
  });

  it("refuses when the attempt ended while the call was checked", async () => {
    const { service, repository } = build();
    repository.save.mockResolvedValue(false);
    await expect(
      service.report(identityOf(), reportOf()),
    ).rejects.toMatchObject({ details: { reason: "step_report_closed" } });
  });
});

describe("AgentPlanStepReportService acceptance", () => {
  it("names identifiers outside the contract and repeated ones", async () => {
    const { service } = build();
    const error = await refusalOf(
      service.report(
        identityOf(),
        reportOf({
          todos: [{ id: "t1" }, { id: "t1" }, { id: "x" }, { id: "work_list" }],
          criteria: [
            { id: "c1", evidence: "" },
            { id: "c1", evidence: "" },
            { id: "y", evidence: "" },
          ],
        }),
      ),
    );
    expect(error.details.problems).toEqual([
      "todos: x is no todo of this step (t1)",
      "criteria: y is no criterion of this step (c1)",
      "todos: t1 is named twice",
      "criteria: c1 is named twice",
    ]);
  });

  it("names an empty contract as none", async () => {
    const { service } = build();
    assess.mockResolvedValue({
      contract: { todos: [], criteria: [] },
      acceptance: { issues: [] },
    });
    const error = await refusalOf(
      service.report(
        identityOf(),
        reportOf({
          todos: [{ id: "x" }],
          criteria: [{ id: "y", evidence: "" }],
        }),
      ),
    );
    expect(error.details.problems[0]).toContain("(none)");
    expect(error.details.problems[1]).toContain("(none)");
  });

  it("returns the findings of the acceptance with the text of their todo", async () => {
    const { service } = build();
    accepted(["todo_open:t1", "criterion_missing:c9", "ticket_changed:t1"]);
    const error = await refusalOf(service.report(identityOf(), reportOf()));
    expect(error.details.problems).toEqual([
      "described todo_open:t1: First",
      "described criterion_missing:c9",
    ]);
  });

  it("ignores the findings for a blocked report", async () => {
    const { service } = build();
    accepted(["todo_open:t1"]);
    await expect(
      service.report(identityOf(), reportOf({ status: "blocked" })),
    ).resolves.toMatchObject({ status: "blocked" });
  });

  it("refuses a completion that cannot be checked, but accepts a blocked one", async () => {
    const { service } = build();
    assess.mockRejectedValue(new Error("tickets"));
    await expect(
      service.report(identityOf(), reportOf()),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      details: { reason: "step_report_invalid" },
    });
    await expect(
      service.report(identityOf(), reportOf({ status: "blocked" })),
    ).resolves.toMatchObject({ status: "blocked" });
  });

  it.each([
    ["no contract", () => readPlanContract.mockReturnValue(null), {}],
    ["no reach", () => undefined, { reach: "other" }],
    ["no instruction", () => undefined, { instruction: 1 }],
    ["no project", () => undefined, { projectId: 1 }],
    ["no provider name", () => undefined, { provider: 1 }],
    ["an unknown provider", () => undefined, { provider: "nobody" }],
  ])("fails on stored terms with %s", async (...[, arrange, extra]) => {
    const { service, repository } = build();
    arrange();
    repository.find.mockResolvedValue(slotOf({ termsJson: termsJson(extra) }));
    await expect(service.report(identityOf(), reportOf())).rejects.toThrow(
      "Invalid step report terms",
    );
  });
});
