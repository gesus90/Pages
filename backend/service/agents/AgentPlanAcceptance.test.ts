import { describe, expect, it } from "vitest";

import {
  evaluatePlanAcceptance,
  evaluateTodoCompletion,
  explicitPlanBlocker,
  planStepOutput,
} from "./AgentPlanAcceptance";

import type {
  AgentPlanContract,
  AgentPlanContractItem,
} from "@/definition/AgentPlanSession";
import type { AgentPlanStepReport } from "@/definition/AgentPlanStepReport";
import type { AgentPlanTicketStates } from "./AgentPlanAcceptance";

function item(
  id: string,
  overrides: Partial<AgentPlanContractItem> = {},
): AgentPlanContractItem {
  return { id, text: id, ticket: null, ...overrides };
}

function contract(
  todos: readonly AgentPlanContractItem[],
  criteria: readonly AgentPlanContractItem[] = [],
): AgentPlanContract {
  return { todos, criteria, tickets: [] };
}

const states: AgentPlanTicketStates = {
  checked: new Map(),
  unreadable: [],
  changed: [],
  isCheckRequired: false,
};

function report(body: unknown): string {
  return `Done.\n\`\`\`pages-report\n${JSON.stringify(body)}\n\`\`\``;
}

const ticketItem = (id: string): AgentPlanContractItem =>
  item(id, { ticket: { id: "ticket-1", key: "KEY-1", itemId: `i-${id}` } });

describe("evaluatePlanAcceptance reports", () => {
  it("accepts a complete report and reads its details", () => {
    const result = evaluatePlanAcceptance(
      contract([item("T1")], [item("K1")]),
      report({
        todos: [{ id: "T1", status: "done" }, "stray"],
        criteria: [{ id: "K1", met: true, evidence: "tested" }],
        decisions: ["a", "", 3, ...Array.from({ length: 25 }, () => "x")],
        summary: "  Fine  ",
      }),
      states,
    );
    expect(result).toMatchObject({
      verdict: "accepted",
      issues: [],
      todos: [{ id: "T1", status: "done" }],
      criteria: [
        { id: "K1", met: true, evidence: "tested", ticketChecked: null },
      ],
      summary: "Fine",
    });
    expect(result.decisions).toHaveLength(20);
    expect(result).not.toHaveProperty("message");
  });

  it("uses the last report block", () => {
    const output = `${report({ todos: [{ id: "T1", status: "open" }] })}\n${report({ todos: [{ id: "T1", status: "done" }] })}`;
    expect(
      evaluatePlanAcceptance(contract([item("T1")]), output, states).verdict,
    ).toBe("accepted");
  });

  it("reports a missing report and keeps every todo missing", () => {
    const result = evaluatePlanAcceptance(
      contract([item("T1")]),
      "text",
      states,
    );
    expect(result.verdict).toBe("open");
    expect(result.issues).toEqual(["report_missing", "todo_missing:T1"]);
    expect(result.decisions).toEqual([]);
    expect(result.summary).toBe("");
  });

  it("reports broken JSON, a missing todo list and missing criteria as invalid", () => {
    const broken = "```pages-report\n{nope\n```";
    expect(evaluatePlanAcceptance(contract([]), broken, states).issues).toEqual(
      ["report_invalid"],
    );
    expect(
      evaluatePlanAcceptance(contract([]), report({}), states).issues,
    ).toEqual(["report_invalid"]);
    expect(
      evaluatePlanAcceptance(
        contract([], [item("K1")]),
        report({ todos: [] }),
        states,
      ).issues,
    ).toEqual(["report_invalid", "criterion_missing:K1"]);
    expect(
      evaluatePlanAcceptance(contract([]), report("text"), states).issues,
    ).toEqual(["report_invalid"]);
  });

  it("names ticket problems and the blocker of the answer", () => {
    const result = evaluatePlanAcceptance(
      contract([]),
      `{"status":"blocked"}\n${report({ todos: [] })}`,
      { ...states, unreadable: ["u"], changed: ["c"] },
    );
    expect(result.issues).toEqual([
      "ticket_unreadable:u",
      "ticket_changed:c",
      "business_blocked",
    ]);
  });
});

describe("evaluatePlanAcceptance todos", () => {
  it("accepts a checked todo without a ticket without a report entry", () => {
    const result = evaluatePlanAcceptance(
      contract([item("T1", { checked: true })]),
      report({ todos: [] }),
      states,
    );
    expect(result.todos).toEqual([{ id: "T1", status: "done" }]);
  });

  it("takes the reported state of an unbound todo", () => {
    const result = evaluatePlanAcceptance(
      contract([item("T1"), item("T2"), item("T3")]),
      report({
        todos: [
          { id: "T1", status: "open" },
          { id: "T2", status: "weird" },
        ],
      }),
      states,
    );
    expect(result.todos.map(({ status }) => status)).toEqual([
      "open",
      "missing",
      "missing",
    ]);
  });

  it("follows the checkbox of a ticket todo", () => {
    const result = evaluatePlanAcceptance(
      contract([ticketItem("T1"), ticketItem("T2"), ticketItem("T3")]),
      report({ todos: [{ id: "T1", status: "done" }] }),
      {
        ...states,
        checked: new Map([
          ["ticket-1\ni-T1", true],
          ["ticket-1\ni-T2", false],
        ]),
      },
    );
    expect(result.todos.map(({ status }) => status)).toEqual([
      "done",
      "open",
      "missing",
    ]);
  });

  it("flags a ticket todo reported done but unchecked, unless reporting is permitted", () => {
    const body = report({ todos: [{ id: "T1", status: "done" }] });
    const checked = new Map([["ticket-1\ni-T1", false]]);
    expect(
      evaluatePlanAcceptance(contract([ticketItem("T1")]), body, {
        ...states,
        checked,
      }).issues,
    ).toEqual(["todo_open:T1", "ticket_unchecked:T1"]);
    expect(
      evaluatePlanAcceptance(contract([ticketItem("T1")]), body, {
        ...states,
        checked,
        canReportTicketTodos: true,
      }),
    ).toMatchObject({ verdict: "accepted", issues: [] });
  });
});

describe("evaluatePlanAcceptance criteria", () => {
  function criteria(body: unknown, overrides = {}): readonly string[] {
    return evaluatePlanAcceptance(
      contract([], [ticketItem("K1")]),
      report({ todos: [], ...(body as object) }),
      { ...states, ...overrides },
    ).issues;
  }

  it("names missing, unmet and unproven criteria", () => {
    expect(criteria({ criteria: [] })).toEqual(["criterion_missing:K1"]);
    expect(criteria({ criteria: [{ id: "K1", met: "yes" }] })).toEqual([
      "criterion_missing:K1",
    ]);
    expect(criteria({ criteria: [{ id: "K1", met: false }] })).toEqual([
      "criterion_unmet:K1",
    ]);
    expect(criteria({ criteria: [{ id: "K1", met: true }] })).toEqual([
      "evidence_missing:K1",
    ]);
    expect(
      criteria({ criteria: [{ id: "K1", met: true, evidence: "<proof>" }] }),
    ).toEqual(["evidence_missing:K1"]);
  });

  it("requires the ticket to be checked when the session can check it", () => {
    const met = { criteria: [{ id: "K1", met: true, evidence: "ok" }] };
    expect(
      criteria(met, {
        isCheckRequired: true,
        checked: new Map([["ticket-1\ni-K1", false]]),
      }),
    ).toEqual(["ticket_unchecked:K1"]);
    expect(
      criteria(met, {
        isCheckRequired: true,
        checked: new Map([["ticket-1\ni-K1", true]]),
      }),
    ).toEqual([]);
    expect(criteria(met, { isCheckRequired: true })).toEqual([]);
  });
});

describe("evaluatePlanAcceptance tool reports", () => {
  const stepReport: AgentPlanStepReport = {
    status: "done",
    message: " All good ",
    todos: [{ id: "T1", status: "done" }],
    criteria: [{ id: "K1", met: true, evidence: "proof text" }],
    decisions: ["d", ""],
    summary: "Summary",
  };

  it("takes the tool report over the text and adds its message", () => {
    const result = evaluatePlanAcceptance(
      contract([item("T1")], [item("K1")]),
      '```json\n{"status":"blocked"}\n```',
      states,
      stepReport,
    );
    expect(result).toMatchObject({
      verdict: "accepted",
      decisions: ["d"],
      summary: "Summary",
      message: "All good",
    });
  });

  it("treats a blocked tool report as a blocker", () => {
    const result = evaluateTodoCompletion(
      contract([item("T1")], [item("K1")]),
      "",
      states,
      { ...stepReport, status: "blocked" },
    );
    expect(result.issues).toEqual(["business_blocked"]);
  });
});

describe("explicitPlanBlocker", () => {
  it.each([
    ['{"status":"blocked"}', "blocked"],
    ['{"status":"FAILED"}', "failed"],
    ['```json\n{"status":"open"}\n```', "open"],
    ['{"status":"error","detail":{"nested":1}} and prose', "error"],
    [
      '{"status":"cancelled",\n"note":"a } \\" {"}\ntrailing prose',
      "cancelled",
    ],
    [
      '```json\n{"status":"incomplete"}\n```\n```json\n{"status":"ok"}\n```',
      "incomplete",
    ],
  ])("finds a blocker in %j", (output, expected) => {
    expect(explicitPlanBlocker(output)).toBe(expected);
  });

  it.each([
    "plain prose",
    '{"status":"done"}',
    '{"status":3}',
    "[1,2]",
    "{ unclosed prose",
    '{"note":"{ \\" } unclosed',
    "```json\nnot json\n```",
    "",
  ])("finds no blocker in %j", (output) => {
    expect(explicitPlanBlocker(output)).toBeNull();
  });
});

describe("planStepOutput", () => {
  const stepReport: AgentPlanStepReport = {
    status: "done",
    message: "message",
    todos: [],
    criteria: [],
    decisions: [],
    summary: "",
  };

  it("hands the message of a silent step on", () => {
    expect(planStepOutput("  ", stepReport)).toBe("message");
    expect(planStepOutput("answer", stepReport)).toBe("answer");
    expect(planStepOutput("", null)).toBe("");
  });
});
