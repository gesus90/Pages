import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { PagesPicaMobilePlanEdit } from "./PagesPicaMobilePlanEdit";

import type { AgentPlanStructureSource } from "@/backend/service/agents/AgentPlanRunStructure";
import type { PicaMobilePlanEditRequest } from "@/definition/PicaMobilePlanEdit";
import type { PicaMobilePlanEditServices } from "./PagesPicaMobilePlanEdit";
import type { PicaMobilePlanEditOutcome } from "./PicaMobilePlansProvider";

vi.mock("@/backend/service/agents/AgentPlanPreparation", () => ({
  // Shows the agent names the plan editing resolves for the agent nodes.
  savedPlanStructure: (
    plan: { readonly steps: readonly unknown[] },
    agentName: AgentPlanStructureSource["agentName"],
  ) => [
    plan.steps.map((step, index) => ({
      id: `n${index}`,
      kind: "agent",
      number: null,
      name: agentName(step as Parameters<typeof agentName>[0]),
      isStep: true,
    })),
  ],
}));

function stub<T>(value: unknown): T {
  return value as T;
}

const session = { userId: "user", sessionToken: "token" };
const activeUser = { id: "user", isActive: true, mustChangePassword: false };

function task(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    key: `DEMO-${id}`,
    title: `Ticket ${id}`,
    statusKey: "open",
    statusName: "Open",
    isDone: false,
    updatedAt: "2026-01-01",
    ...overrides,
  };
}

const stack = {
  id: "stack",
  type: "stack",
  name: "Stack",
  entries: [
    { id: "e1", type: "task", taskId: "1" },
    { id: "e2", type: "task", taskId: "gone" },
    { id: "p", type: "parameter", name: "Value" },
    { id: "f", type: "asset", file: { fileName: "a.txt" } },
  ],
};

function planView(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "plan",
    name: "Plan",
    revision: 4,
    canEdit: true,
    workspaceId: "w",
    nodes: [stack, { id: "other", type: "agent" }],
    edges: [],
    steps: [
      { agentId: "a", configuration: { name: "Pinned" } },
      { agentId: "a" },
      { agentId: "missing" },
    ],
    ...overrides,
  };
}

function sourcesView(): Record<string, unknown> {
  return {
    agents: [{ id: "a", name: "Agent" }],
    tasks: [task("1"), task("2")],
    phases: [{ key: "open", name: "Open", isDone: false, extra: 1 }],
  };
}

function setup(): {
  readonly editor: PagesPicaMobilePlanEdit;
  readonly auth: ReturnType<typeof vi.fn>;
  readonly view: ReturnType<typeof vi.fn>;
  readonly control: ReturnType<typeof vi.fn>;
  readonly controlRun: ReturnType<typeof vi.fn>;
  readonly sources: ReturnType<typeof vi.fn>;
  readonly save: ReturnType<typeof vi.fn>;
  readonly write: ReturnType<typeof vi.fn>;
  readonly isRecorded: ReturnType<typeof vi.fn>;
} {
  const auth = vi.fn(async (): Promise<unknown> => activeUser);
  const view = vi.fn(async () => planView());
  const control = vi.fn(async (): Promise<unknown> => ({ status: "idle" }));
  const controlRun = vi.fn(async (): Promise<unknown> => ({
    id: "run",
    planId: "plan",
    userId: "user",
    status: "running",
    planRevision: 4,
  }));
  const sources = vi.fn(async (): Promise<unknown> => sourcesView());
  const save = vi.fn(async (): Promise<unknown> => undefined);
  const write = vi.fn(async (): Promise<unknown> => ({
    runId: "run",
    status: "running",
    revision: 4,
    planRevision: 4,
  }));
  const isRecorded = vi.fn(async () => false);
  const services = stub<PicaMobilePlanEditServices>({
    authService: { getAuthenticatedUser: auth },
    agentPlanService: { view, control, controlRun, sources, save },
    agentPlanCommands: { write, isRecorded },
  });
  return {
    editor: new PagesPicaMobilePlanEdit(async () => services),
    auth,
    view,
    control,
    controlRun,
    sources,
    save,
    write,
    isRecorded,
  };
}

type Setup = ReturnType<typeof setup>;

function ask(
  held: Setup,
  type: string,
  payload: Record<string, unknown> = {},
): Promise<PicaMobilePlanEditOutcome> {
  return held.editor.answer(
    session,
    stub<PicaMobilePlanEditRequest>({
      type,
      payload: { planId: "plan", ...payload },
    }),
  );
}

function payloadOf(outcome: PicaMobilePlanEditOutcome): unknown {
  return outcome.kind === "answered" ? outcome.answer.payload : outcome;
}

let held: Setup;

beforeEach(() => {
  held = setup();
});

describe("PagesPicaMobilePlanEdit reading", () => {
  it("ends the session for an account that no longer holds", async () => {
    held.auth.mockResolvedValue(null);

    expect(await ask(held, "plan_edit_get")).toEqual({ kind: "sessionEnded" });
    expect(held.view).not.toHaveBeenCalled();
  });

  it("shows an idle plan with its stacks and agent names", async () => {
    const outcome = await ask(held, "plan_edit_get");

    expect(payloadOf(outcome)).toMatchObject({
      planId: "plan",
      revision: 4,
      canEdit: true,
      canRun: true,
      state: "idle",
      latestRun: null,
      canRestart: false,
      flow: [
        {
          nodes: [{ name: "Pinned" }, { name: "Agent" }, { id: "n2" }],
        },
      ],
      stacks: [
        {
          id: "stack",
          name: "Stack",
          entries: [
            { id: "e1", taskId: "1", ticket: { key: "DEMO-1" } },
            { id: "e2", taskId: "gone", ticket: null },
            { id: "p", type: "parameter", name: "Value" },
            { id: "f", type: "asset", name: "a.txt" },
          ],
        },
      ],
    });
    expect(payloadOf(outcome)).not.toHaveProperty("resumeKind");
    expect(payloadOf(outcome)).not.toHaveProperty("resumeBlock");
  });

  it("shows a paused run with what continues it", async () => {
    held.control.mockResolvedValue({
      status: "paused",
      runId: "run",
      canPlay: false,
      canRestart: true,
      canResume: true,
      resumeKind: "pause",
      resumeBlock: { code: "c", action: "stop", holderRunId: "h", text: "x" },
    });

    expect(payloadOf(await ask(held, "plan_edit_get"))).toMatchObject({
      state: "paused",
      latestRun: { runId: "run", status: "paused" },
      canRestart: true,
      resumeKind: "pause",
      resumeBlock: { code: "c", action: "stop", holderRunId: "h" },
    });
  });

  it("names a finished run without its identifier and block holder", async () => {
    held.control.mockResolvedValue({
      status: "failed",
      runId: null,
      resumeBlock: { code: "c", action: "stop" },
    });

    const payload = payloadOf(await ask(held, "plan_edit_get")) as {
      latestRun: unknown;
      resumeBlock: unknown;
      state: string;
    };

    expect(payload.state).toBe("idle");
    expect(payload.latestRun).toEqual({ status: "failed" });
    expect(payload.resumeBlock).toEqual({ code: "c", action: "stop" });
  });

  it("stays readable without the choices of the workspace", async () => {
    held.sources.mockRejectedValue(new AgentError("workspace_unavailable"));

    expect(payloadOf(await ask(held, "plan_edit_get"))).toMatchObject({
      stacks: [{ entries: [{ ticket: null }, {}, {}, {}] }],
    });

    held.sources.mockRejectedValue(new Error("down"));
    await expect(ask(held, "plan_edit_get")).rejects.toThrow("down");
  });
});

describe("PagesPicaMobilePlanEdit refusals", () => {
  it.each([
    [new AgentError("plan_access_denied"), "not_found"],
    [new AgentError("forbidden"), "forbidden"],
    [new AgentError("plan_conflict"), "conflict"],
    [new AgentOperationError("NOT_FOUND"), "not_found"],
  ])("answers %s in the codes of the protocol", async (error, code) => {
    held.view.mockRejectedValue(error);

    expect(await ask(held, "plan_edit_get")).toMatchObject({
      kind: "refused",
      code,
    });
  });

  it("names the reason of an invalid request when there is one", async () => {
    const reasons = [
      new AgentError("plan_invalid"),
      new AgentOperationError("INVALID_REQUEST", { reason: "graph_invalid" }),
      new AgentOperationError("INVALID_REQUEST"),
    ];
    const details = [];

    for (const error of reasons) {
      held.view.mockRejectedValueOnce(error);
      const outcome = await ask(held, "plan_edit_get");
      expect(outcome).toMatchObject({ code: "invalid_request" });
      details.push((outcome as { details?: unknown }).details);
    }

    expect(details).toEqual([
      { reason: "plan_invalid" },
      { reason: "graph_invalid" },
      undefined,
    ]);
  });

  it("rethrows failures of Pages", async () => {
    for (const error of [
      new Error("down"),
      new AgentOperationError("CONFIRMATION_REQUIRED"),
    ]) {
      held.view.mockRejectedValueOnce(error);
      await expect(ask(held, "plan_edit_get")).rejects.toBe(error);
    }
  });
});

describe("PagesPicaMobilePlanEdit ticket search", () => {
  function search(
    payload: Record<string, unknown> = {},
  ): Promise<PicaMobilePlanEditOutcome> {
    return ask(held, "plan_ticket_search", payload);
  }

  async function found(
    payload: Record<string, unknown> = {},
  ): Promise<string[]> {
    const page = payloadOf(await search(payload)) as {
      tickets: { id: string }[];
    };
    return page.tickets.map((ticket) => ticket.id);
  }

  it("lists the last changed first, then by key number and identifier", async () => {
    held.sources.mockResolvedValue({
      agents: [],
      tasks: [
        task("10"),
        task("9"),
        task("z", { key: "DEMO-9" }),
        task("new", { updatedAt: "2026-02-01" }),
        task("old", { updatedAt: "2025-01-01" }),
        task("9", { key: "DEMO-9" }),
      ],
    });

    expect(await found()).toEqual(["new", "9", "9", "z", "10", "old"]);
  });

  it("matches every word in key and title and the phase", async () => {
    held.sources.mockResolvedValue({
      agents: [],
      tasks: [
        task("1", { title: "Fix the login" }),
        task("2", { title: "Fix the logout", statusKey: "done" }),
      ],
    });

    expect(await found({ query: "  FIX demo-1 " })).toEqual(["1"]);
    expect(await found({ query: "fix", statusKey: "done" })).toEqual(["2"]);
  });

  it("pages through the matches", async () => {
    held.sources.mockResolvedValue({
      agents: [],
      tasks: Array.from({ length: 51 }, (value, index) => task(`${index}`)),
    });

    expect(payloadOf(await search())).toMatchObject({
      total: 51,
      nextCursor: "50",
      phases: [],
    });
    expect(payloadOf(await search({ cursor: "50" }))).toMatchObject({
      tickets: [{ id: "50" }],
      nextCursor: null,
    });
  });

  it("names the phases of the project", async () => {
    expect(payloadOf(await search())).toMatchObject({
      phases: [{ key: "open", name: "Open", isDone: false }],
    });
  });

  it("refuses an account without the workspace of the plan", async () => {
    held.sources.mockRejectedValue(new AgentError("workspace_unavailable"));

    expect(await search()).toMatchObject({ code: "forbidden" });
  });
});

describe("PagesPicaMobilePlanEdit stack save", () => {
  const kept = [{ entryId: "p" }, { entryId: "f" }];

  function save(
    entries: readonly unknown[],
    overrides: Record<string, unknown> = {},
  ): Promise<PicaMobilePlanEditOutcome> {
    return ask(held, "plan_stack_save", {
      stackId: "stack",
      expectedRevision: 4,
      entries,
      ...overrides,
    });
  }

  it("refuses without the right, on another revision or during a run", async () => {
    held.view.mockResolvedValueOnce(planView({ canEdit: false }));
    expect(await save(kept)).toMatchObject({ code: "forbidden" });

    expect(await save(kept, { expectedRevision: 3 })).toMatchObject({
      code: "conflict",
      currentRevision: 4,
      details: { plan: { revision: 4 } },
    });

    held.control.mockResolvedValue({ status: "running" });
    const locked = await save(kept);
    expect(locked).toMatchObject({
      code: "plan_locked",
      details: { plan: { state: "running" } },
    });
    expect(locked).not.toHaveProperty("currentRevision");
    expect(held.save).not.toHaveBeenCalled();
  });

  it("refuses an unknown stack", async () => {
    expect(await save(kept, { stackId: "other" })).toMatchObject({
      code: "not_found",
    });
  });

  it.each([
    ["stack_entry_unknown", [{ entryId: "nope" }]],
    ["stack_entry_repeated", [{ entryId: "p" }, { entryId: "p" }]],
    ["stack_ticket_repeated", [{ taskId: "1" }, { entryId: "e1" }]],
    ["stack_ticket_unavailable", [{ taskId: "hidden" }]],
    ["stack_entry_missing", [{ entryId: "p" }]],
  ])("refuses entries with %s", async (reason, entries) => {
    expect(await save(entries)).toMatchObject({
      code: "invalid_request",
      details: { reason },
    });
    expect(held.save).not.toHaveBeenCalled();
  });

  it("saves the entries in order and keeps those of held tickets", async () => {
    const outcome = await save([...kept, { taskId: "2" }, { taskId: "1" }]);

    expect(held.save).toHaveBeenCalledWith(
      "user",
      "plan",
      expect.objectContaining({
        revision: 4,
        nodes: [
          expect.objectContaining({
            id: "stack",
            entries: [
              stack.entries[2],
              stack.entries[3],
              { id: expect.any(String) as string, type: "task", taskId: "2" },
              stack.entries[0],
            ],
          }),
          { id: "other", type: "agent" },
        ],
      }),
    );
    expect(outcome).toMatchObject({
      answer: { type: "plan_stack_saved", payload: { stackId: "stack" } },
    });
  });

  it("saves nothing for an unchanged stack", async () => {
    const outcome = await save(
      stack.entries.map((entry) => ({ entryId: entry.id })),
    );

    expect(held.save).not.toHaveBeenCalled();
    expect(outcome.kind).toBe("answered");
  });

  it.each([
    ["plan_conflict", "conflict"],
    ["plan_pause_required", "plan_locked"],
  ] as const)("answers a save lost to %s", async (error, code) => {
    held.save.mockRejectedValue(new AgentError(error));

    expect(await save(kept)).toMatchObject({
      code,
      details: { plan: { planId: "plan" } },
    });
  });

  it("passes other failures of the save on", async () => {
    held.save.mockRejectedValueOnce(new AgentError("plan_invalid"));
    expect(await save(kept)).toMatchObject({
      details: { reason: "plan_invalid" },
    });

    held.save.mockRejectedValueOnce(new Error("down"));
    await expect(save(kept)).rejects.toThrow("down");
  });
});

function start(expectedRevision = 4): Promise<PicaMobilePlanEditOutcome> {
  return ask(held, "plan_start", { operationId: "op", expectedRevision });
}

describe("PagesPicaMobilePlanEdit start", () => {
  it("refuses without the right to run", async () => {
    held.view.mockResolvedValue(planView({ rights: { canRun: false } }));

    expect(await start()).toMatchObject({ code: "forbidden" });
    expect(held.write).not.toHaveBeenCalled();
  });

  it("starts nothing for another revision", async () => {
    expect(await start(3)).toMatchObject({
      code: "conflict",
      currentRevision: 4,
    });
    expect(held.isRecorded).toHaveBeenCalledWith("user", "op");
    expect(held.write).not.toHaveBeenCalled();
  });

  it("answers the run of a repeated start after the plan changed", async () => {
    held.isRecorded.mockResolvedValue(true);

    expect(await start(3)).toMatchObject({
      answer: { type: "plan_started", payload: { runId: "run" } },
    });
  });

  it("starts with the play command of the plan page", async () => {
    const outcome = await start();

    expect(held.write).toHaveBeenCalledWith("user", "plans.play", {
      operationId: "op",
      planId: "plan",
    });
    expect(payloadOf(outcome)).toEqual({
      planId: "plan",
      runId: "run",
      status: "running",
      planRevision: 4,
    });
  });

  it("falls back to the revision of the command", async () => {
    held.write.mockResolvedValue({
      runId: "run",
      status: "paused",
      revision: 9,
    });

    expect(payloadOf(await start())).toMatchObject({ planRevision: 9 });
    expect(held.controlRun).not.toHaveBeenCalled();
  });

  it.each([
    [{ runId: "run", status: "running" }],
    [{ revision: 4, status: "running" }],
    [{ revision: 4, runId: "run", status: "idle" }],
    [{ revision: 4, runId: "run", status: "deleted" }],
  ])("fails for an acknowledgement without its run: %o", async (result) => {
    held.write.mockResolvedValue(result);

    await expect(start()).rejects.toThrow("without its run");
  });

  it("refuses a reused operation and passes other refusals on", async () => {
    held.write.mockRejectedValueOnce(new AgentOperationError("CONFLICT"));
    expect(await start()).toMatchObject({
      code: "invalid_request",
      details: { reason: "operation_id_reused" },
    });

    held.write.mockRejectedValueOnce(new AgentError("plan_workspace_conflict"));
    expect(await start()).toMatchObject({
      details: { reason: "plan_workspace_conflict" },
    });
  });
});

describe("PagesPicaMobilePlanEdit start acknowledged with the receipt of the queued command", () => {
  const receipt = {
    planId: "plan",
    revision: 4,
    runId: "run",
    action: "plans.play",
    command: {
      id: "command",
      runId: "run",
      action: "start",
      status: "accepted",
      acceptedAt: "2026-01-01T00:00:00Z",
    },
  };

  beforeEach(() => {
    held.write.mockResolvedValue(receipt);
  });

  it("answers the state Pages stored for the run", async () => {
    expect(payloadOf(await start())).toEqual({
      planId: "plan",
      runId: "run",
      status: "running",
      planRevision: 4,
    });
    expect(held.controlRun).toHaveBeenCalledWith("user", "run");
  });

  it("answers a run that ended and the revision it continues", async () => {
    held.controlRun.mockResolvedValue({
      id: "run",
      planId: "plan",
      userId: "user",
      status: "succeeded",
      planRevision: 4,
      continuation: { version: 1, planRevision: 6, adoptedAt: "2026" },
    });

    expect(payloadOf(await start())).toEqual({
      planId: "plan",
      runId: "run",
      status: "completed",
      planRevision: 6,
    });
  });

  it("refuses a receipt that names a run of another plan", async () => {
    held.controlRun.mockResolvedValue({
      id: "run",
      planId: "other",
      userId: "user",
      status: "running",
      planRevision: 4,
    });

    expect(await start()).toMatchObject({ code: "not_found" });
  });
});
