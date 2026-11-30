import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  evaluatePlanAcceptance,
  evaluateTodoCompletion,
} from "./AgentPlanAcceptance";
import { buildPlanContract } from "./AgentPlanContract";
import { AgentPlanStepAssessment } from "./AgentPlanStepAssessment";

import type { AgentPlanSessionTerms } from "./AgentPlanStepAssessment";

vi.mock("./AgentPlanAcceptance", () => ({
  evaluatePlanAcceptance: vi.fn(),
  evaluateTodoCompletion: vi.fn(),
}));
vi.mock("./AgentPlanContract", () => ({ buildPlanContract: vi.fn() }));

/** Narrows a deliberately partial test double to the type the code under test expects. */
function cast<T>(value: unknown): T {
  return value as T;
}

type Item = Record<string, unknown>;

function contractOf(overrides: Item = {}): Item {
  return {
    completion: "criteria",
    completionGate: false,
    tickets: [],
    todos: [],
    criteria: [],
    ...overrides,
  };
}

function termsOf(
  contract: Item = contractOf(),
  reach = "read",
): AgentPlanSessionTerms {
  return cast<never>({ contract, instruction: "do it", reach });
}

function ticketOf(
  id: string,
  key: string,
  hash: string,
  items: Item[] = [],
): Item {
  return { id, key, checklist: { requirementsHash: hash, items } };
}

const tasks = { checklist: vi.fn() };
const progress = { current: vi.fn() };
const scope = {
  userId: "user",
  projectId: "project",
  provider: "claude_code",
} as const;

function accepted(todos: Item[] = [], issues: string[] = []): Item {
  return { verdict: "accepted", todos, issues };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(buildPlanContract).mockReturnValue(contractOf() as never);
  vi.mocked(evaluatePlanAcceptance).mockReturnValue(accepted() as never);
  vi.mocked(evaluateTodoCompletion).mockReturnValue(accepted() as never);
});

describe("AgentPlanStepAssessment.assess", () => {
  it("evaluates acceptance criteria against live tickets", async () => {
    const terms = termsOf(
      contractOf({
        tickets: [
          { id: "t1", requirementsHash: "h" },
          { id: "t2" },
          { id: "t3", requirementsHash: "same" },
        ],
      }),
      "write",
    );
    tasks.checklist
      .mockResolvedValueOnce(
        ticketOf("t1", "K-1", "new", [{ id: "i", checked: true }]),
      )
      .mockResolvedValueOnce(ticketOf("t2", "K-2", "x"))
      .mockResolvedValueOnce(ticketOf("t3", "K-3", "same"))
      .mockResolvedValueOnce(ticketOf("unknown", "K-9", "x"));
    const assessment = new AgentPlanStepAssessment(tasks);
    const result = await assessment.assess(terms, "output", scope);
    expect(result.acceptance).toMatchObject({ verdict: "accepted" });
    const states = vi.mocked(evaluatePlanAcceptance).mock.calls[0][2];
    expect(states.changed).toEqual(["K-1"]);
    expect(states.checked.get("t1\ni")).toBe(true);
    expect(states.isCheckRequired).toBe(true);
    expect(states.canReportTicketTodos).toBe(false);
    expect(evaluateTodoCompletion).not.toHaveBeenCalled();
  });

  it("does not require a check for read-only turns and passes the step report", async () => {
    const assessment = new AgentPlanStepAssessment(tasks);
    const report = cast<never>({ summary: "x" });
    await assessment.assess(termsOf(), "output", scope, report);
    const call = vi.mocked(evaluatePlanAcceptance).mock.calls[0];
    expect(call[2].isCheckRequired).toBe(false);
    expect(call[2].canReportTicketTodos).toBe(true);
    expect(call[3]).toBe(report);
  });

  it("evaluates todo completion and passes the own progress", async () => {
    const previous = contractOf({ completion: "todos", completionGate: true });
    progress.current.mockResolvedValue(previous);
    vi.mocked(buildPlanContract).mockReturnValue(
      contractOf({ completion: "todos" }) as never,
    );
    const assessment = new AgentPlanStepAssessment(tasks, progress);
    await assessment.assess(termsOf(), "output", {
      ...scope,
      provider: "codex_cli",
      requiresWorkList: true,
      progress: { runId: "r", stepId: "s", attemptId: "a" },
    });
    expect(progress.current).toHaveBeenCalledWith(
      {
        runId: "r",
        stepId: "s",
        attemptId: "a",
        checksNativePlan: true,
        requiresWorkList: true,
      },
      expect.anything(),
    );
    expect(buildPlanContract).toHaveBeenCalledWith("do it", [], {
      isReadOnly: true,
      completion: "todos",
      completionGate: true,
    });
    expect(evaluateTodoCompletion).toHaveBeenCalled();
    expect(evaluatePlanAcceptance).not.toHaveBeenCalled();
  });
});

describe("AgentPlanStepAssessment.assess contracts", () => {
  it("falls back to the frozen contract without a progress source", async () => {
    const assessment = new AgentPlanStepAssessment(tasks);
    await assessment.assess(termsOf(contractOf({ completion: "todos" })), "o", {
      ...scope,
      progress: { runId: "r", stepId: "s", attemptId: "a" },
    });
    expect(buildPlanContract).toHaveBeenCalledWith(
      "do it",
      [],
      expect.objectContaining({ completion: "todos" }),
    );
    progress.current.mockResolvedValue(undefined);
    await new AgentPlanStepAssessment(tasks, progress).assess(termsOf(), "o", {
      ...scope,
      progress: { runId: "r", stepId: "s", attemptId: "a" },
    });
    expect(progress.current).toHaveBeenCalledWith(
      expect.objectContaining({ checksNativePlan: false }),
      expect.anything(),
    );
  });

  it("reconciles the ids of requirements with the previous contract", async () => {
    const previous = contractOf({
      todos: [
        { id: "T2", text: "keep", ticket: null, checked: true },
        { id: "T5", text: "ticket", ticket: { id: "t", itemId: "i" } },
        { id: "A1", text: "own", ticket: null, agent: true },
        { id: "Tx", text: "weird", ticket: null },
      ],
      criteria: [{ id: "K1", text: "crit", ticket: null }],
    });
    progress.current.mockResolvedValue(previous);
    vi.mocked(buildPlanContract).mockReturnValue(
      contractOf({
        todos: [
          { id: "T2", text: "keep", ticket: null },
          { id: "n2", text: "ticket", ticket: { id: "t", itemId: "i" } },
          { id: "n3", text: "ticket", ticket: { id: "t", itemId: "other" } },
          { id: "n4", text: "ticket", ticket: { id: "u", itemId: "i" } },
          { id: "n5", text: "new", ticket: null, checked: false },
          { id: "n6", text: "keep", ticket: { id: "t", itemId: "i" } },
          { id: "Tx", text: "weird", ticket: null },
        ],
        criteria: [{ id: "K1", text: "crit", ticket: null }],
      }) as never,
    );
    const assessment = new AgentPlanStepAssessment(tasks, progress);
    const { contract } = await assessment.assess(termsOf(), "o", {
      ...scope,
      progress: { runId: "r", stepId: "s", attemptId: "a" },
    });
    expect(contract.todos.map((todo) => todo.id)).toEqual([
      "T2",
      "T5",
      "T6",
      "T7",
      "T8",
      "T9",
      "Tx",
      "A1",
    ]);
    expect(contract.todos[0]).toMatchObject({ checked: true });
    expect(contract.todos[1]).not.toHaveProperty("checked");
    expect(contract.criteria[0].id).toBe("K1");
  });
});

describe("native plan obligation", () => {
  async function assess(acceptance: Item, todos: Item[]): Promise<Item> {
    vi.mocked(buildPlanContract).mockReturnValue(
      contractOf({ todos }) as never,
    );
    vi.mocked(evaluatePlanAcceptance).mockReturnValue(acceptance as never);
    const result = await new AgentPlanStepAssessment(tasks).assess(
      termsOf(contractOf({ todos })),
      "o",
      scope,
    );
    return result.acceptance as never;
  }

  const obligation = [{ id: "PAGES_PLAN", text: "plan", ticket: null }];

  it("leaves acceptance alone without the obligation", async () => {
    const acceptance = accepted();
    await expect(assess(acceptance, [])).resolves.toBe(acceptance);
  });

  it("reopens a done obligation and an accepted verdict", async () => {
    const result = await assess(
      accepted(
        [
          { id: "PAGES_PLAN", status: "done" },
          { id: "other", status: "done" },
        ],
        ["todo_done:PAGES_PLAN", "other_issue"],
      ),
      obligation,
    );
    expect(result).toEqual({
      verdict: "open",
      todos: [
        { id: "PAGES_PLAN", status: "open" },
        { id: "other", status: "done" },
      ],
      issues: ["other_issue", "todo_open:PAGES_PLAN"],
    });
  });

  it("adds a missing obligation and keeps a rejected verdict", async () => {
    const result = await assess(
      { verdict: "rejected", todos: [], issues: [] },
      obligation,
    );
    expect(result).toEqual({
      verdict: "rejected",
      todos: [{ id: "PAGES_PLAN", status: "open" }],
      issues: ["todo_open:PAGES_PLAN"],
    });
  });
});
