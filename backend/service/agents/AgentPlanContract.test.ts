import { describe, expect, it } from "vitest";

import {
  REPORT_EVIDENCE_PLACEHOLDER,
  buildPlanContract,
  renderPlanAssignment,
} from "./AgentPlanContract";

import type { AgentPlanAssignment } from "./AgentPlanContract";
import type { AgentPlanContract } from "@/definition/AgentPlanSession";
import type { AgentPlanTicketChecklist } from "./AgentPlanTasks";
import type { AgentSessionRunBranch } from "@/definition/AgentPlanRunBranch";
import type { AgentChecklistItem } from "@/definition/AgentTicketChecklist";

function item(
  id: string,
  source: AgentChecklistItem["source"],
  checked = false,
): AgentChecklistItem {
  return {
    id,
    source,
    text: `Text ${id}`,
    checked,
    order: 0,
    depth: 0,
    parentId: null,
  };
}

function ticket(
  items: readonly AgentChecklistItem[],
  key = "KEY-1",
): AgentPlanTicketChecklist {
  return {
    id: `id-${key}`,
    key,
    title: `Title ${key}`,
    checklist: {
      items,
      contentHash: "content",
      requirementsHash: "hash",
      markers: new Map(),
      criteria: new Map(),
    },
  };
}

function contract(
  overrides: Partial<AgentPlanContract> = {},
): AgentPlanContract {
  return { todos: [], criteria: [], tickets: [], ...overrides };
}

function assignment(
  overrides: Partial<AgentPlanAssignment> = {},
): AgentPlanAssignment {
  return {
    contract: contract(),
    usesMcp: false,
    isReadOnly: false,
    provider: "codex_cli",
    runnerLabel: "Runner",
    instanceId: "instance",
    directory: "/work",
    ...overrides,
  };
}

const withTicket = contract({
  todos: [
    { id: "T1", text: "Open", checked: false, ticket: null },
    { id: "T2", text: "Done", checked: true, ticket: null },
    {
      id: "T3",
      text: "Linked",
      checked: false,
      ticket: { id: "id-KEY-1", key: "KEY-1", itemId: "item-3" },
    },
  ],
  criteria: [{ id: "K1", text: "Criterion", ticket: null }],
  tickets: [{ id: "id-KEY-1", key: "KEY-1" }],
});

describe("buildPlanContract", () => {
  it("returns an empty contract without any work", () => {
    expect(buildPlanContract("plain text", [], { isReadOnly: false })).toEqual({
      todos: [],
      criteria: [],
      tickets: [],
    });
  });

  it("builds todos, ticket todos, criteria and a hash per ticket", () => {
    const result = buildPlanContract(
      "- [ ] First\n- [x] Second",
      [
        ticket([item("a", "description", true), item("b", "criteria")]),
        ticket([item("c", "criteria")], "KEY-2"),
      ],
      { isReadOnly: false },
    );
    expect(result.todos.map((todo) => todo.id)).toEqual([
      "T1",
      "T2",
      "T3",
      "T4",
      "T5",
    ]);
    expect(result.todos[0]).toMatchObject({ text: "First", checked: false });
    expect(result.todos[2]?.ticket).toEqual({
      id: "id-KEY-1",
      key: "KEY-1",
      itemId: "a",
    });
    expect(result.criteria.map((criterion) => criterion.id)).toEqual([
      "K1",
      "K2",
    ]);
    expect(result.tickets[0]).toEqual({
      id: "id-KEY-1",
      key: "KEY-1",
      title: "Title KEY-1",
      requirementsHash: "hash",
    });
  });

  it("adds the default criterion by mode, only when a todo exists", () => {
    const readOnly = buildPlanContract("- [ ] Read", [], { isReadOnly: true });
    const writing = buildPlanContract("- [ ] Write", [], { isReadOnly: false });
    expect(readOnly.criteria[0]?.text).toContain("closing report answers");
    expect(writing.criteria[0]?.text).toContain("result is in the workspace");
  });

  it("keeps todo list nodes free of criteria and carries the gate", () => {
    const completionGate = { version: 1 as const, requiredChecks: ["lint"] };
    const result = buildPlanContract(
      "- [ ] First",
      [ticket([item("b", "criteria")])],
      { isReadOnly: false, completion: "todos", completionGate },
    );
    expect(result).toMatchObject({ completion: "todos", completionGate });
    expect(result.criteria).toEqual([]);
  });
});

describe("renderPlanAssignment with criteria", () => {
  it("renders open todos, criteria, the example and tickets", () => {
    const text = renderPlanAssignment(
      assignment({ contract: withTicket, requiresAcceptance: true }),
    );
    expect(text).toContain("- KEY-1 (ID `id-KEY-1`)");
    expect(text).toContain("- **T1**: Open");
    expect(text).toContain("(ticket KEY-1, checklist item `item-3`)");
    expect(text).not.toContain("**T2**");
    expect(text).toContain("- **K1**: Criterion");
    expect(text).toContain(REPORT_EVIDENCE_PLACEHOLDER);
    expect(text).toContain("Include a fenced pages-report block");
    expect(text).toContain("This is an internal group step.");
    expect(text).toContain("Mode YOLO");
  });

  it("states that no todos are open and omits tickets", () => {
    const text = renderPlanAssignment(assignment());
    expect(text).toContain("Keine offenen TODOs.");
    expect(text).not.toContain("### Tickets");
    expect(text).toContain("You may include a fenced pages-report block");
    expect(text).toContain("A technical turn completion never establishes");
  });

  it("renders node acceptance, the work gate and read-only access", () => {
    const node = renderPlanAssignment(
      assignment({
        requiresAcceptance: true,
        acceptanceScope: "node",
        isReadOnly: true,
        contract: withTicket,
      }),
    );
    expect(node).toContain("This agent node requires business acceptance.");
    expect(node).toContain('Mode "Lesend"');
    const gate = renderPlanAssignment(
      assignment({
        contract: contract({
          completionGate: { version: 1, requiredChecks: ["lint", "check"] },
        }),
      }),
    );
    expect(gate).toContain("Required checks: lint, check.");
  });

  it("renders the MCP variants for writing and read-only sessions", () => {
    const none = renderPlanAssignment(assignment({ usesMcp: true }));
    expect(none).toContain("connected with the tools your account may use");
    expect(none).toContain("report_step_result");
    expect(none).toContain("Only if that tool is unavailable");
    expect(none).not.toContain("also checks its ticket checkbox");
    const writing = renderPlanAssignment(
      assignment({ usesMcp: true, contract: withTicket }),
    );
    expect(writing).toContain("set_ticket_checklist_item");
    expect(writing).toContain("also checks its ticket checkbox");
    const readOnly = renderPlanAssignment(
      assignment({ usesMcp: true, isReadOnly: true, contract: withTicket }),
    );
    expect(readOnly).toContain("Do not try to change tickets");
    expect(readOnly).not.toContain("also checks its ticket checkbox");
    const readOnlyNoTicket = renderPlanAssignment(
      assignment({ usesMcp: true, isReadOnly: true }),
    );
    expect(readOnlyNoTicket).toContain("lets you read Pages content");
    expect(readOnlyNoTicket).not.toContain("Do not try to change tickets");
  });

  it("asks for the report tool when acceptance is required through MCP", () => {
    const text = renderPlanAssignment(
      assignment({ usesMcp: true, requiresAcceptance: true }),
    );
    expect(text).toContain("report them through `report_step_result`");
  });

  it("renders the native work list of a runner that has one", () => {
    const native = renderPlanAssignment(assignment());
    const none = renderPlanAssignment(assignment({ provider: "antigravity" }));
    expect(native).toContain("### Your work list");
    expect(none).not.toContain("### Your work list");
  });

  it("renders the GitHub rules only with a project connection", () => {
    expect(
      renderPlanAssignment(assignment({ hasProjectGitHub: true })),
    ).toContain("PAGES_GIT_PUBLISH");
    expect(renderPlanAssignment(assignment())).not.toContain(
      "PAGES_GIT_PUBLISH",
    );
  });
});

describe("renderPlanAssignment with a todo list", () => {
  const todos = { ...withTicket, completion: "todos" as const };

  it("renders open todos and the optional report of a plain session", () => {
    const text = renderPlanAssignment(
      assignment({ contract: todos, requiresAcceptance: false }),
    );
    expect(text).toContain("### Todo list");
    expect(text).not.toContain("### Acceptance criteria");
    expect(text).toContain("A pages-report block is optional");
    expect(text).toContain("- **T1**: Open");
    expect(text).toContain("- KEY-1 (ID `id-KEY-1`)");
  });

  it("renders the required report, no open todos and no tickets", () => {
    const text = renderPlanAssignment(
      assignment({
        contract: contract({ completion: "todos" }),
        requiresAcceptance: true,
      }),
    );
    expect(text).toContain("Include this pages-report block");
    expect(text).toContain("No assigned TODOs are open.");
    expect(text).not.toContain("### Tickets");
  });

  it("renders the MCP variants", () => {
    const writing = renderPlanAssignment(
      assignment({ contract: todos, usesMcp: true }),
    );
    expect(writing).toContain("set_ticket_status");
    expect(writing).toContain("Only if that tool is unavailable");
    expect(writing).toContain("report_step_result");
    const noTicket = renderPlanAssignment(
      assignment({
        contract: contract({ completion: "todos" }),
        usesMcp: true,
      }),
    );
    expect(noTicket).toContain("connected with the tools your account may use");
    const readOnly = renderPlanAssignment(
      assignment({ contract: todos, usesMcp: true, isReadOnly: true }),
    );
    expect(readOnly).toContain("name the todos you finished");
    const readOnlyNoTicket = renderPlanAssignment(
      assignment({
        contract: contract({ completion: "todos" }),
        usesMcp: true,
        isReadOnly: true,
      }),
    );
    expect(readOnlyNoTicket).not.toContain("name the todos you finished");
    expect(readOnlyNoTicket).toContain("lets you read Pages content");
  });
});

describe("run branch lines", () => {
  const target: NonNullable<AgentSessionRunBranch["expected"]> = {
    workspaceId: "workspace",
    workspaceName: null,
    directory: "/work",
    branch: "feature/x",
    declared: null,
    observed: { state: "branch", branch: "feature/x" },
    state: "confirmed",
    stepId: "prepare",
    recordedAt: "2026-01-01T00:00:00Z",
  };

  function render(runBranch: AgentSessionRunBranch): string {
    return renderPlanAssignment(assignment({ runBranch }));
  }

  it("states a branch no preparation set up, only when one is checked out", () => {
    expect(
      render({
        expected: null,
        actual: { state: "branch", branch: "main" },
        check: "missing",
      }),
    ).toContain(
      "no preparation of this run set one up; `main` is checked out.",
    );
    expect(
      render({
        expected: null,
        actual: { state: "unreadable" },
        check: "unreadable",
      }),
    ).not.toContain("Run branch");
  });

  it("states a matching branch and each kind of difference", () => {
    expect(
      render({
        expected: target,
        actual: { state: "branch", branch: "feature/x" },
        check: "matches",
      }),
    ).toContain("Run branch: `feature/x` (checked out).");
    const texts = [
      [{ state: "branch", branch: "other" }, "`other` is checked out"],
      [
        { state: "detached", commit: "0123456789abcdef" },
        "HEAD is detached at `0123456789ab`",
      ],
      [{ state: "no_repository" }, "the workspace is no Git repository"],
      [{ state: "unreadable" }, "Pages could not read the Git state"],
    ] as const;
    for (const [actual, text] of texts)
      expect(render({ expected: target, actual, check: "differs" })).toContain(
        text,
      );
  });
});
