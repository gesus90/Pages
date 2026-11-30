import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  AgentPlanStepProgressService,
  WORK_LIST_OBLIGATION_ID,
  readStepLiveProgress,
} from "./AgentPlanStepProgressService";

import type { StoredPlanStepProgress } from "@/backend/database/repositories/agent/AgentPlanStepProgressRepository";
import type { AgentPlanContract } from "@/definition/AgentPlanSession";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/agents/AgentPlanSessionInput", () => ({
  readPlanContract: (input: unknown) => input ?? null,
}));

function loose(value: unknown): never {
  return value as never;
}

const NOW = "2026-01-01T00:00:00.000Z";

type Stub = ReturnType<typeof vi.fn>;

function item(id: string, extra: object = {}): Record<string, unknown> {
  return { id, text: `Todo ${id}`, ticket: null, checked: false, ...extra };
}

function contractOf(...todos: object[]): never {
  return loose({ tickets: [], todos });
}

const ticketRef = { id: "ticket-1", itemId: "item-1" };

function identityOf(reach: string | undefined = undefined): never {
  return loose({
    userId: "u",
    run: { runId: "run-1", stepId: "scope-1", reach },
  });
}

function slotOf(contract: object = contractOf(item("T1"), item("T2"))): {
  readonly runId: string;
  readonly stepId: string;
  readonly attemptId: string;
  readonly termsJson: string;
} {
  return {
    runId: "run-1",
    stepId: "step-1",
    attemptId: "attempt-1",
    termsJson: JSON.stringify({ contract }),
  };
}

function stored(
  todos: object[],
  extra: { attemptId?: string; contract?: object; scope?: string } = {},
): StoredPlanStepProgress {
  return {
    runId: "run-1",
    stepId: "step-1",
    attemptId: extra.attemptId ?? "attempt-1",
    activity: "earlier activity",
    updatedAt: "earlier",
    todosJson: JSON.stringify({
      scope: extra.scope ?? "",
      contract: extra.contract ?? null,
      todos,
    }),
  };
}

interface Built {
  readonly service: AgentPlanStepProgressService;
  readonly reports: { readonly find: Stub };
  readonly progress: {
    readonly find: Stub;
    readonly save: Stub;
    readonly listForRun: Stub;
  };
  readonly agentTodos: {
    readonly findPlan: Stub;
    readonly findEntries: Stub;
    readonly saveReported: Stub;
  };
  readonly tickets: { readonly read: Stub; readonly set: Stub };
}

function build(
  options: {
    agentTodos?: boolean;
    tickets?: boolean;
    defaultClock?: boolean;
  } = {},
): Built {
  const reports = { find: vi.fn().mockResolvedValue(slotOf()) };
  const progress = {
    find: vi.fn().mockResolvedValue(null),
    save: vi.fn(),
    listForRun: vi.fn().mockResolvedValue([]),
  };
  const agentTodos = {
    findPlan: vi.fn().mockResolvedValue(undefined),
    findEntries: vi.fn().mockResolvedValue([]),
    saveReported: vi.fn().mockResolvedValue(true),
  };
  const tickets = {
    read: vi.fn().mockResolvedValue({ result: { revision: 4 } }),
    set: vi.fn(),
  };
  const service = new AgentPlanStepProgressService(
    loose({
      reports,
      progress,
      ...(options.defaultClock ? {} : { clock: () => NOW }),
      ...(options.tickets === false ? {} : { tickets }),
      ...(options.agentTodos === false ? {} : { agentTodos }),
    }),
  );
  return { service, reports, progress, agentTodos, tickets };
}

function savedState(progress: { save: Stub }): {
  readonly todosJson: string;
  readonly activity: string | null;
  readonly state: { readonly todos: readonly object[] };
} {
  const call = progress.save.mock.calls.at(-1)?.[0] as {
    todosJson: string;
    activity: string | null;
  };
  return {
    ...call,
    state: JSON.parse(call.todosJson) as { todos: object[] },
  };
}

describe("readStepLiveProgress", () => {
  it("reads a stored row", () => {
    expect(
      readStepLiveProgress(stored([{ id: "T1", status: "done" }]) as never),
    ).toMatchObject({
      attemptId: "attempt-1",
      todos: [{ id: "T1", status: "done" }],
      activity: "earlier activity",
    });
  });

  it("returns nothing for an unreadable row", () => {
    expect(
      readStepLiveProgress(loose({ ...stored([]), todosJson: "{" })),
    ).toBeNull();
  });
});

describe("AgentPlanStepProgressService.update (1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses a caller without a run", async () => {
    await expect(
      build().service.update(loose({ userId: "u" }), {}),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("names the problems of invalid input", async () => {
    const { service } = build();
    await expect(service.update(identityOf(), undefined)).rejects.toMatchObject(
      {
        code: "INVALID_REQUEST",
      },
    );
    await expect(service.update(identityOf(), "text")).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
    await expect(
      service.update(identityOf(), { todos: [{ id: "T1", status: "bogus" }] }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("refuses a step without a running turn", async () => {
    const { service, reports } = build();
    reports.find.mockResolvedValue(null);
    await expect(
      service.update(identityOf(), { todos: [], activity: "x" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses a report whose stored terms carry no contract", async () => {
    const { service, reports } = build();
    reports.find.mockResolvedValue({
      ...slotOf(),
      termsJson: JSON.stringify({}),
    });
    await expect(
      service.update(identityOf(), { todos: [], activity: "x" }),
    ).rejects.toThrow("Invalid step report terms");
  });

  it("refuses todos the step does not have", async () => {
    const { service, reports } = build();
    await expect(
      service.update(identityOf(), {
        todos: [{ id: "X", status: "done" }],
      }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    reports.find.mockResolvedValue(slotOf(contractOf()));
    await expect(
      service.update(identityOf(), { todos: [{ id: "X", status: "done" }] }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("stores the states of the reported todos and keeps done work done", async () => {
    const { service, progress } = build();
    progress.find.mockResolvedValue(
      stored([
        { id: "T1", status: "done" },
        { id: "T2", status: "open" },
      ]),
    );
    const receipt = await service.update(identityOf(), {
      todos: [
        { id: "T1", status: "active" },
        { id: "T2", status: "in_progress", priority: "high" },
        { id: WORK_LIST_OBLIGATION_ID, status: "done" },
      ],
    });
    expect(receipt.todos).toEqual([
      { id: "T1", status: "done" },
      { id: "T2", status: "active" },
    ]);
    expect(receipt.activity).toBe("earlier activity");
    expect(savedState(progress).state.todos).toEqual(receipt.todos);
  });
});

describe("AgentPlanStepProgressService.update (2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens unreported todos and takes a new activity line", async () => {
    const { service, progress } = build();
    const receipt = await service.update(identityOf(), {
      todos: [],
      activity: "  Working  ",
    });
    expect(receipt.todos).toEqual([
      { id: "T1", status: "open" },
      { id: "T2", status: "open" },
    ]);
    expect(receipt.activity).toBe("Working");
    expect(savedState(progress).activity).toBe("Working");
    progress.find.mockResolvedValue(null);
    const first = await service.update(identityOf(), {
      todos: [{ id: "T1", status: "done" }],
    });
    expect(first.activity).toBeNull();
  });
});

describe("AgentPlanStepProgressService.update ticket todos", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const report = { todos: [{ id: "T2", status: "done" }] };
  const ticketContract = contractOf(
    item("T1"),
    item("T2", { ticket: ticketRef }),
  );

  function ticketed(
    options: { agentTodos?: boolean; tickets?: boolean } = {},
  ): Built {
    const built = build(options);
    built.reports.find.mockResolvedValue(slotOf(ticketContract));
    return built;
  }

  it("checks the ticket item through the checklist service", async () => {
    const { service, tickets } = ticketed();
    await service.update(identityOf(), report);
    expect(tickets.set).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ticketId: "ticket-1",
        itemId: "item-1",
        checked: true,
        expectedRevision: 4,
      }),
    );
  });

  it("skips todos that are open, read-only or not ticket work", async () => {
    const { service, tickets } = ticketed();
    await service.update(identityOf(), {
      todos: [{ id: "T2", status: "active" }],
    });
    await service.update(identityOf("read"), report);
    await service.update(identityOf(), {
      todos: [{ id: "T1", status: "done" }],
    });
    expect(tickets.set).not.toHaveBeenCalled();
  });

  it("refuses ticket work without a checklist service", async () => {
    const { service } = ticketed({ tickets: false });
    await expect(service.update(identityOf(), report)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("retries a conflict and gives up after three attempts", async () => {
    const conflict = new AgentOperationError("CONFLICT");
    const retried = ticketed();
    retried.tickets.set
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict);
    await retried.service.update(identityOf(), report);
    expect(retried.tickets.set).toHaveBeenCalledTimes(3);

    const failing = ticketed();
    failing.tickets.set.mockRejectedValue(conflict);
    await expect(failing.service.update(identityOf(), report)).rejects.toBe(
      conflict,
    );
    expect(failing.tickets.set).toHaveBeenCalledTimes(3);
  });

  it("does not retry other errors", async () => {
    const forbidden = new AgentOperationError("FORBIDDEN");
    const denied = ticketed();
    denied.tickets.set.mockRejectedValue(forbidden);
    await expect(denied.service.update(identityOf(), report)).rejects.toBe(
      forbidden,
    );
    const broken = ticketed();
    const boom = new Error("boom");
    broken.tickets.set.mockRejectedValue(boom);
    await expect(broken.service.update(identityOf(), report)).rejects.toBe(
      boom,
    );
    expect(broken.tickets.set).toHaveBeenCalledTimes(1);
  });
});

describe("AgentPlanStepProgressService.update own work list", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const plan = [
    { text: "First", status: "completed" },
    { text: "Second", status: "open", priority: "low" },
  ];

  it("refuses a list without the repository", async () => {
    await expect(
      build({ agentTodos: false }).service.update(identityOf(), {
        todos: [],
        plan,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("stores the list and returns it in the receipt", async () => {
    const { service, agentTodos } = build();
    const receipt = await service.update(identityOf(), { todos: [], plan });
    expect(receipt.plan?.map((todo) => todo.text)).toEqual(["First", "Second"]);
    expect(agentTodos.saveReported).toHaveBeenCalledTimes(1);
    expect(receipt.notice).toBeUndefined();
  });

  it("answers with the stored list when the report is outdated", async () => {
    const { service, agentTodos } = build();
    const previous = [{ id: "1", text: "Newer", status: "open" }];
    agentTodos.findEntries.mockResolvedValue(previous);
    agentTodos.saveReported.mockResolvedValue(false);
    const receipt = await service.update(identityOf(), { todos: [], plan });
    expect(receipt.plan).toEqual(previous);
  });

  it("names a missing list in the receipt", async () => {
    const { service, agentTodos } = build();
    agentTodos.findPlan.mockResolvedValue(null);
    expect(
      (await service.update(identityOf(), { todos: [], activity: "x" })).notice,
    ).toContain("work list is missing");
    agentTodos.findPlan.mockResolvedValue([]);
    expect(
      (await service.update(identityOf(), { todos: [], activity: "x" })).notice,
    ).toBeDefined();
    agentTodos.findPlan.mockResolvedValue([
      { id: "1", text: "x", status: "open" },
    ]);
    expect(
      (await service.update(identityOf(), { todos: [], activity: "x" })).notice,
    ).toBeUndefined();
    expect(
      (
        await build({ agentTodos: false }).service.update(identityOf(), {
          todos: [],
          activity: "x",
        })
      ).notice,
    ).toBeUndefined();
  });
});

describe("AgentPlanStepProgressService.initialize (1)", () => {
  const scope = {
    runId: "run-1",
    stepId: "step-1",
    attemptId: "attempt-2",
    iteration: "iteration-1",
  };

  it("starts fresh without stored progress", async () => {
    const { service, progress } = build();
    const result = await service.initialize(
      scope,
      contractOf(item("T1"), item("T2", { checked: true })),
    );
    expect(result.todos).toHaveLength(2);
    const saved = savedState(progress);
    expect(saved.activity).toBeNull();
    expect(saved.state.todos).toEqual([
      { id: "T1", status: "open" },
      { id: "T2", status: "done" },
    ]);
  });

  it("falls back to the source run of a resumed run", async () => {
    const { service, progress } = build();
    await service.initialize(
      { ...scope, sourceRunId: "run-0" },
      contractOf(item("T1")),
    );
    expect(progress.find).toHaveBeenCalledWith("run-0", "step-1");
  });

  it("retains the work of the same iteration with the same tickets", async () => {
    const { service, progress } = build();
    const earlierContract = contractOf(
      item("T1", { checked: true }),
      item("T2"),
    );
    progress.find.mockResolvedValue(
      stored(
        [
          { id: "T1", status: "done" },
          { id: "T2", status: "active" },
        ],
        { scope: "iteration-1", contract: earlierContract },
      ),
    );
    const result = await service.initialize(
      scope,
      contractOf(item("T1"), item("T2")),
    );
    expect(result.todos.map((todo) => [todo.id, todo.checked])).toEqual([
      ["T1", true],
      ["T2", false],
    ]);
    const saved = savedState(progress);
    expect(saved.activity).toBe("earlier activity");
    expect(saved.state.todos).toEqual([
      { id: "T1", status: "done" },
      { id: "T2", status: "active" },
    ]);
  });

  it("keeps no activity when the stored row has none and compares ticket IDs", async () => {
    const { service, progress } = build();
    const withTicket = {
      tickets: [{ id: "t9" }],
      todos: [item("T1")],
    };
    progress.find.mockResolvedValue({
      ...stored([{ id: "T1", status: "open" }], {
        scope: "iteration-1",
        contract: withTicket,
      }),
      activity: null,
    });
    await service.initialize(scope, withTicket as never);
    expect(savedState(progress).activity).toBeNull();
    expect(savedState(progress).state.todos).toEqual([
      { id: "T1", status: "open" },
    ]);
  });
});

describe("AgentPlanStepProgressService.initialize (2)", () => {
  const scope = {
    runId: "run-1",
    stepId: "step-1",
    attemptId: "attempt-2",
    iteration: "iteration-1",
  };

  it("starts over for another iteration or other tickets", async () => {
    const { service, progress } = build({ defaultClock: true });
    progress.find.mockResolvedValue(
      stored([{ id: "T1", status: "done" }], {
        scope: "other",
        contract: contractOf(item("T1")),
      }),
    );
    const result = await service.initialize(scope, contractOf(item("T1")));
    expect(result.todos[0]?.checked).toBe(false);
    expect(progress.save.mock.calls[0]?.[0].updatedAt).toMatch(/^\d{4}-/u);
    progress.find.mockResolvedValue(
      stored([{ id: "T1", status: "done" }], {
        scope: "iteration-1",
        contract: { tickets: [{ id: "t9" }], todos: [item("T1")] },
      }),
    );
    const other = await service.initialize(scope, contractOf(item("T1")));
    expect(other.todos[0]?.checked).toBe(false);
    expect(savedState(progress).activity).toBeNull();
  });
});

describe("AgentPlanStepProgressService.current", () => {
  const scope = { runId: "run-1", stepId: "step-1", attemptId: "attempt-1" };

  it("marks completed work and drops the obligation todo", async () => {
    const { service, progress } = build();
    progress.find.mockResolvedValue(
      stored([
        { id: "T1", status: "done" },
        { id: "T2", status: "done" },
      ]),
    );
    const result = await service.current(
      scope,
      contractOf(
        item("T1"),
        item("T2", { ticket: ticketRef }),
        item(WORK_LIST_OBLIGATION_ID),
      ),
    );
    expect(result.todos.map((todo) => [todo.id, todo.checked])).toEqual([
      ["T1", true],
      ["T2", false],
    ]);
  });

  it("ignores progress of another attempt", async () => {
    const { service, progress } = build();
    progress.find.mockResolvedValue(
      stored([{ id: "T1", status: "done" }], { attemptId: "attempt-0" }),
    );
    const result = await service.current(scope, contractOf(item("T1")));
    expect(result.todos[0]?.checked).toBe(false);
  });

  it("checks a received native list for completeness", async () => {
    const { service, agentTodos } = build();
    const check = { ...scope, checksNativePlan: true };
    const open = (todos: object[]): Promise<AgentPlanContract> => {
      agentTodos.findPlan.mockResolvedValue(todos);
      return service.current(check, contractOf(item("T1")));
    };
    const empty = await open([]);
    expect(empty.todos.at(-1)?.text).toContain("Complete your work list");
    const pending = await open([
      { id: "1", text: "Left over", status: "open" },
      { id: "2", text: "Finished", status: "done" },
    ]);
    expect(pending.todos.at(-1)).toMatchObject({
      id: WORK_LIST_OBLIGATION_ID,
      text: expect.stringContaining("Left over") as string,
    });
    const complete = await open([{ id: "1", text: "Done", status: "done" }]);
    expect(
      complete.todos.some((todo) => todo.id === WORK_LIST_OBLIGATION_ID),
    ).toBe(false);
    expect(complete.todos.some((todo) => todo.agent)).toBe(true);
  });

  it("demands a work list for reports through Pages", async () => {
    const { service, agentTodos } = build();
    const check = { ...scope, requiresWorkList: true };
    for (const plan of [null, []]) {
      agentTodos.findPlan.mockResolvedValue(plan);
      const result = await service.current(check, contractOf(item("T1")));
      expect(result.todos.at(-1)?.id).toBe(WORK_LIST_OBLIGATION_ID);
    }
    agentTodos.findPlan.mockResolvedValue([
      { id: "1", text: "x", status: "done" },
    ]);
    expect(
      (await service.current(check, contractOf(item("T1")))).todos.some(
        (todo) => todo.id === WORK_LIST_OBLIGATION_ID,
      ),
    ).toBe(false);
    agentTodos.findPlan.mockResolvedValue(undefined);
    expect(
      (await service.current(check, contractOf(item("T1")))).todos,
    ).toHaveLength(1);
    expect(
      (await service.current(scope, contractOf(item("T1")))).todos,
    ).toHaveLength(1);
  });

  it("works without the native todo repository", async () => {
    const { service } = build({ agentTodos: false });
    expect(
      (await service.current(scope, contractOf(item("T1")))).todos,
    ).toHaveLength(1);
  });
});

describe("AgentPlanStepProgressService reads", () => {
  it("lists the readable progress of a run", async () => {
    const { service, progress } = build();
    progress.listForRun.mockResolvedValue([
      { ...stored([{ id: "T1", status: "open" }]), stepId: "s1" },
      { ...stored([]), stepId: "broken", todosJson: "{" },
    ]);
    const map = await service.listForRun("run-1");
    expect([...map.keys()]).toEqual(["s1"]);
  });

  it("finds the progress of one step", async () => {
    const { service, progress } = build();
    expect(await service.find("run-1", "step-1")).toBeNull();
    progress.find.mockResolvedValue(stored([]));
    expect(await service.find("run-1", "step-1")).toMatchObject({
      attemptId: "attempt-1",
    });
  });

  it("names a missing work list for the first call of an attempt", async () => {
    const { service, agentTodos, reports } = build();
    agentTodos.findPlan.mockResolvedValue(null);
    expect(await service.pendingNotice(identityOf())).toContain("work list");
    agentTodos.findPlan.mockResolvedValue([{ id: "1" }]);
    expect(await service.pendingNotice(identityOf())).toBeUndefined();
    expect(await service.pendingNotice(loose({ userId: "u" }))).toBeUndefined();
    reports.find.mockResolvedValue(null);
    expect(await service.pendingNotice(identityOf())).toBeUndefined();
    expect(
      await build({ agentTodos: false }).service.pendingNotice(identityOf()),
    ).toBeUndefined();
  });
});
