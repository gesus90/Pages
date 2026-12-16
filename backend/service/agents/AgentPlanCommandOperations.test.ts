import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { emptyAgentPlan } from "@/definition/AgentPlan";
import { requirePlanRevision } from "@/backend/database/repositories/agent/AgentPlanRepository";

import { AgentPlanCommandOperations } from "./AgentPlanCommandOperations";
import { readPlanCommand } from "./AgentPlanCommandInput";

import type { Mock } from "vitest";
import type {
  Database,
  DatabaseTransaction,
} from "@/backend/database/Database";
import type {
  AgentPlanRun,
  AgentPlanStep,
  AgentPlanView,
} from "@/definition/AgentPlan";
import type { AgentPlanRunJournal } from "./AgentPlanJournal";
import type { AgentPlanService } from "./AgentPlanService";
import type { AgentPlanTemplateService } from "./AgentPlanTemplateService";

const lockCommands = vi.hoisted(() => ({ write: vi.fn(async () => "locks") }));
const forcedCommands = vi.hoisted(() => ({
  write: vi.fn(async () => "forced"),
}));
const templateCommands = vi.hoisted(() => ({
  write: vi.fn(async () => "templates"),
}));

vi.mock("@/backend/database/repositories/agent/AgentPlanRepository", () => ({
  requirePlanRevision: vi.fn(async () => {}),
}));
vi.mock("./AgentPlanWorkspaceLockCommands", () => ({
  AgentPlanWorkspaceLockCommands: class {
    public write = lockCommands.write;
  },
}));
vi.mock("./AgentPlanForcedReleaseCommands", () => ({
  AgentPlanForcedReleaseCommands: class {
    public write = forcedCommands.write;
  },
}));
vi.mock("./AgentPlanTemplateCommands", () => ({
  AgentPlanTemplateCommands: class {
    public write = templateCommands.write;
  },
}));
vi.mock("./AgentPlanCommandInput", async (original) => {
  const actual = await original<{ readPlanCommand: typeof readPlanCommand }>();
  return { ...actual, readPlanCommand: vi.fn(actual.readPlanCommand) };
});
vi.mock("./AgentPlanControlViews", () => ({
  readPlanControlEntry: vi.fn(async () => ({ status: "idle" })),
}));

/** The commands read a few methods of each collaborator; a fake provides those. */
function fake<T>(parts: object): T {
  return parts as T;
}

interface Change {
  readonly journal: (transaction: DatabaseTransaction) => Promise<void>;
}

type RunCall = (...args: unknown[]) => Promise<AgentPlanRun>;

function isJournal(value: unknown): value is AgentPlanRunJournal {
  return typeof value === "function";
}

const NODE: AgentPlanStep = {
  id: "node",
  type: "agent",
  x: 0,
  y: 0,
  agentId: "a",
  personalAgentId: null,
  instruction: "",
  bindings: {},
};

function planView(overrides: Partial<AgentPlanView> = {}): AgentPlanView {
  return {
    ...emptyAgentPlan(),
    id: "plan",
    ownerId: "user",
    projectId: "project",
    workspaceId: "ws",
    revision: 4,
    canEdit: true,
    projectName: "Project",
    github: null,
    nodes: [
      NODE,
      {
        id: "loop",
        type: "loop",
        name: "l",
        x: 0,
        y: 0,
        steps: [{ ...NODE, id: "member" }],
        edges: [],
        runs: 1,
        runsSource: "value",
        bindings: {},
        countMode: "max",
        sessionPolicy: "reuse",
        condition: null,
      },
      { id: "task", type: "task", x: 0, y: 0, taskId: "t" },
    ],
    ...overrides,
  };
}

function runOf(overrides: Partial<AgentPlanRun> = {}): AgentPlanRun {
  return {
    id: "run",
    planId: "plan",
    planName: "Plan",
    planRevision: 4,
    userId: "user",
    startedAt: "2026-01-01T00:00:00Z",
    status: "running",
    stopRequested: false,
    steps: [],
    ...overrides,
  };
}

interface Fixture {
  readonly operations: AgentPlanCommandOperations;
  readonly plans: {
    readonly play: Mock<RunCall>;
    readonly resume: Mock<RunCall>;
    readonly pause: Mock<RunCall>;
    readonly stop: Mock<RunCall>;
    readonly run: Mock<() => Promise<AgentPlanRun>>;
    readonly controlRun: Mock<() => Promise<AgentPlanRun>>;
    readonly clone: Mock<(...args: unknown[]) => Promise<string>>;
    readonly remove: Mock<(...args: unknown[]) => Promise<void>>;
  };
  readonly templates: {
    readonly save: Mock<(...args: unknown[]) => Promise<void>>;
  };
  readonly transaction: DatabaseTransaction;
}

function memoryDatabase(): {
  readonly database: Pick<Database, "transaction">;
  readonly transaction: DatabaseTransaction;
} {
  const store = new Map<string, readonly string[]>();
  const transaction: DatabaseTransaction = {
    query: async (statement, parameters) => {
      const entry = store.get(String(parameters?.operation_id));
      return entry ? [[...entry]] : [];
    },
    execute: async (statement, parameters) => {
      store.set(String(parameters?.operation_id), [
        String(parameters?.fingerprint),
        String(parameters?.operation),
        String(parameters?.result_json),
      ]);
    },
  };
  return {
    transaction,
    database: fake<Pick<Database, "transaction">>({
      transaction: async (work: (t: DatabaseTransaction) => Promise<unknown>) =>
        work(transaction),
    }),
  };
}

function fixture(
  options: { readonly view?: AgentPlanView; readonly run?: AgentPlanRun } = {},
): Fixture {
  const { database, transaction } = memoryDatabase();
  const view = options.view ?? planView();
  const run = options.run ?? runOf();
  const journalled = async (...args: unknown[]): Promise<AgentPlanRun> => {
    const journal = args.at(-1);
    if (isJournal(journal)) await journal(transaction, run);
    return run;
  };
  const journalChange = async (...args: unknown[]): Promise<void> => {
    const change = args[2];
    if (typeof change === "object" && change !== null)
      await fake<Change>(change).journal(transaction);
  };
  const plans = {
    view: vi.fn(async () => view),
    remove: vi.fn(journalChange),
    keep: vi.fn(async (...args: unknown[]) => {
      await journalChange(...args);
      return true;
    }),
    clone: vi.fn(async (...args: unknown[]) => {
      const journal = args.at(-1);
      if (typeof journal === "function")
        await journal(transaction, "plan", {
          planId: "copy",
          revision: 1,
          sourcePlanId: "plan",
          sourceRevision: 4,
          workspaceId: "ws",
          adjustments: [{ code: "workspace_replaced" }],
        });
      return "copy";
    }),
    play: vi.fn<RunCall>(journalled),
    resume: vi.fn<RunCall>(journalled),
    pause: vi.fn<RunCall>(journalled),
    stop: vi.fn<RunCall>(journalled),
    run: vi.fn(async () => run),
    controlRun: vi.fn(async () => run),
  };
  const templates = {
    save: vi.fn(async (...args: unknown[]) => {
      const journal = args.at(3);
      if (typeof journal === "function")
        await journal(transaction, { id: "template" });
    }),
    list: vi.fn(async () => [{ id: "template" }]),
  };
  return {
    operations: new AgentPlanCommandOperations({
      database,
      plans: fake<AgentPlanService>(plans),
      templates: fake<AgentPlanTemplateService>(templates),
    }),
    plans,
    templates,
    transaction,
  };
}

const BASE = { operationId: "op", planId: "plan" };

async function failure(action: Promise<unknown>): Promise<string> {
  try {
    await action;
  } catch (error: unknown) {
    if (error instanceof AgentOperationError)
      return error.details && "reason" in error.details
        ? String(error.details.reason)
        : error.code;
    throw error;
  }
  return "none";
}

beforeEach(() => {
  vi.mocked(requirePlanRevision).mockClear();
});

describe("write", () => {
  it("hands the forced release on", async () => {
    const subject = fixture();
    expect(
      await subject.operations.write(
        "user",
        "plans.workspace_locks.force_release",
        { planId: "plan" },
      ),
    ).toBe("forced");
    expect(forcedCommands.write).toHaveBeenCalledWith("user", {
      planId: "plan",
    });
  });

  it("hands the workspace lock release and template commands on", async () => {
    const subject = fixture();
    expect(
      await subject.operations.write(
        "user",
        "plans.workspace_locks.release",
        {},
      ),
    ).toBe("locks");
    expect(
      await subject.operations.write("user", "plans.templates.update", {}),
    ).toBe("templates");
    expect(
      await subject.operations.write("user", "plans.templates.delete", {}),
    ).toBe("templates");
  });

  it("starts a plan, reports the run and answers a repetition from the store", async () => {
    const subject = fixture();
    const first = await subject.operations.write("user", "plans.play", BASE);
    expect(first).toMatchObject({
      planId: "plan",
      runId: "run",
      action: "plans.play",
      status: "running",
      planRevision: 4,
      control: { status: "idle" },
    });
    await subject.operations.write("user", "plans.play", BASE);
    expect(subject.plans.play).toHaveBeenCalledTimes(1);
  });

  it("reports the continuation revision of a run", async () => {
    const subject = fixture({
      run: runOf({
        continuation: { version: 1, planRevision: 9, adoptedAt: "2026" },
      }),
    });
    expect(
      await subject.operations.write("user", "plans.play", BASE),
    ).toMatchObject({ planRevision: 9, revision: 9 });
  });

  it("returns the receipt of a command without reading the run", async () => {
    const subject = fixture({
      run: runOf({
        command: {
          id: "c",
          runId: "run",
          action: "stop",
          status: "accepted",
          acceptedAt: "2026-01-01T00:00:00Z",
        },
      }),
    });
    expect(
      await subject.operations.write("user", "plans.stop", {
        ...BASE,
        runId: "run",
      }),
    ).toMatchObject({ action: "plans.stop", command: { id: "c" } });
  });

  it.each([
    ["plans.pause", "pause", "run"],
    ["plans.resume", "resume", "run"],
    ["plans.stop", "stop", "controlRun"],
  ] as const)("controls a run with %s", async (operation, method, reader) => {
    const subject = fixture();
    await subject.operations.write("user", operation, {
      ...BASE,
      runId: "run",
    });
    expect(subject.plans[method]).toHaveBeenCalled();
    expect(subject.plans[reader]).toHaveBeenCalled();
  });
});

describe("write refusals", () => {
  const control = { ...BASE, runId: "run" };

  it.each([
    ["a run of another plan", runOf({ planId: "other" }), "plans.pause"],
    ["a run of another person", runOf({ userId: "someone" }), "plans.pause"],
    ["a run with another identity", runOf({ id: "different" }), "plans.stop"],
  ] as const)("refuses %s", async (name, run, operation) => {
    const subject = fixture({ run });
    expect(
      await failure(subject.operations.write("user", operation, control)),
    ).toBe("NOT_FOUND");
  });

  it("lets a person stop the run of another person", async () => {
    const subject = fixture({ run: runOf({ userId: "someone" }) });
    expect(
      await failure(subject.operations.write("user", "plans.stop", control)),
    ).toBe("none");
  });

  it("refuses a run that does not belong to the plan the view names", async () => {
    const subject = fixture({ view: planView({ id: "renamed" }) });
    expect(
      await failure(subject.operations.write("user", "plans.pause", control)),
    ).toBe("NOT_FOUND");
  });

  it("refuses a command the person has no right for", async () => {
    const readOnly = fixture({ view: planView({ canEdit: false }) });
    expect(
      await failure(readOnly.operations.write("user", "plans.play", BASE)),
    ).toBe("FORBIDDEN");
    expect(
      await failure(
        readOnly.operations.write("user", "plans.keep", {
          ...BASE,
          expectedRevision: 4,
        }),
      ),
    ).toBe("FORBIDDEN");
  });

  it("refuses a changed plan for commands that name a revision", async () => {
    const subject = fixture();
    expect(
      await failure(
        subject.operations.write("user", "plans.keep", {
          ...BASE,
          expectedRevision: 3,
        }),
      ),
    ).toBe("CONFLICT");
  });
});

describe("start rejections", () => {
  async function rejected(entry: {
    issues?: boolean;
    filtered?: boolean;
  }): Promise<Fixture> {
    const subject = fixture();
    subject.plans.play.mockImplementation(async (...args: unknown[]) => {
      const journal = args.at(-1);
      if (isJournal(journal))
        await journal.recordStartRejection?.(subject.transaction, {
          id: "r",
          createdAt: "2026-01-01T00:00:00Z",
          action: "play",
          planRevision: 4,
          isSavedRevision: true,
          error: "plan_invalid",
          reservation: "not_requested",
          targetResolution: "unknown",
          ...(entry.issues
            ? { issues: [{ nodeId: "n", port: null, problem: "remoteModel" }] }
            : {}),
          ...(entry.filtered === undefined
            ? {}
            : { issueDetailsFiltered: entry.filtered }),
          conflict: null,
        });
      throw new AgentError("plan_invalid");
    });
    return subject;
  }

  it("keeps the rejection and replays it as the same refusal", async () => {
    for (const entry of [
      { issues: true, filtered: true },
      { issues: true },
      { filtered: false },
      {},
    ]) {
      const subject = await rejected(entry);
      const first = await failure(
        subject.operations.write("user", "plans.play", BASE),
      );
      const repeated = await failure(
        subject.operations.write("user", "plans.play", BASE),
      );
      if (entry.issues) expect(first).toBe("graph_invalid");
      expect(repeated).toBe(first);
    }
  });
});

describe("delete and keep", () => {
  const input = { ...BASE, expectedRevision: 4 };

  it("deletes an own plan and replays the deletion", async () => {
    const subject = fixture();
    expect(
      await subject.operations.write("user", "plans.delete", input),
    ).toMatchObject({
      deleted: true,
      status: "deleted",
      action: "plans.delete",
    });
    expect(
      await subject.operations.write("user", "plans.delete", input),
    ).toMatchObject({ deleted: true, revision: 4 });
    expect(subject.plans.remove).toHaveBeenCalledTimes(1);
  });

  it("lets an administrator delete a foreign plan and refuses others", async () => {
    const foreign = planView({ ownerId: "someone" });
    const admin = fixture({
      view: {
        ...foreign,
        rights: {
          canRead: true,
          canEdit: true,
          canRun: true,
          canManageTeams: true,
          canChangeOwner: true,
          canDelete: true,
          isAdministrator: true,
          isAdminAccess: false,
        },
      },
    });
    await admin.operations.write("user", "plans.delete", input);
    expect(admin.plans.remove).toHaveBeenCalled();
    const stranger = fixture({ view: foreign });
    expect(
      await failure(stranger.operations.write("user", "plans.delete", input)),
    ).toBe("FORBIDDEN");
  });

  it.each([
    ["a one-time plan", true, 5],
    ["a regular plan", false, 4],
  ])("keeps %s", async (name, oneShot, revision) => {
    const subject = fixture({ view: planView({ oneShot }) });
    expect(
      await subject.operations.write("user", "plans.keep", input),
    ).toMatchObject({ revision, action: "plans.keep" });
  });
});

describe("clone", () => {
  const input = { ...BASE, expectedRevision: 4, name: "Copy" };

  it("copies with every option and returns the receipt", async () => {
    const subject = fixture();
    const result = await subject.operations.write("user", "plans.clone", {
      ...input,
      workspaceId: "other",
      oneShot: true,
      ownerId: "owner",
      teams: [],
      executionTarget: { kind: "local" },
    });
    expect(subject.plans.clone).toHaveBeenCalledWith(
      "user",
      "plan",
      {
        name: "Copy",
        expectedRevision: 4,
        workspaceId: "other",
        oneShot: true,
        ownerId: "owner",
        teams: [],
        executionTarget: { kind: "local" },
      },
      expect.any(Function),
    );
    expect(result).toMatchObject({
      planId: "copy",
      sourcePlanId: "plan",
      adjustments: [{ code: "workspace_replaced" }],
      action: "plans.clone",
      status: "idle",
    });
  });

  it("copies without options", async () => {
    const subject = fixture();
    await subject.operations.write("user", "plans.clone", input);
    expect(subject.plans.clone.mock.calls[0]?.[2]).toEqual({
      name: "Copy",
      expectedRevision: 4,
    });
  });
});

describe("saving a template", () => {
  const input = { ...BASE, expectedRevision: 4, nodeId: "node", name: "T" };

  it("saves a node, also one inside a loop", async () => {
    const subject = fixture();
    const result = await subject.operations.write(
      "user",
      "plans.templates.save",
      input,
    );
    expect(result).toMatchObject({ templateId: "template", revision: 4 });
    expect(requirePlanRevision).toHaveBeenCalledWith(
      subject.transaction,
      "plan",
      4,
    );
    await subject.operations.write("user", "plans.templates.save", {
      ...input,
      operationId: "nested",
      nodeId: "member",
    });
    expect(subject.templates.save).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an unknown node", "missing"],
    ["a node that is no template", "task"],
  ])("refuses %s", async (name, nodeId) => {
    const subject = fixture();
    expect(
      await failure(
        subject.operations.write("user", "plans.templates.save", {
          ...input,
          nodeId,
        }),
      ),
    ).toBe("element_missing");
  });
});

describe("requests the reader cannot produce", () => {
  /** Makes the reader return the request with some fields changed once. */
  function readAs(
    operation: Parameters<typeof readPlanCommand>[0],
    input: Record<string, unknown>,
    change: Partial<ReturnType<typeof readPlanCommand>>,
  ): void {
    const actual = vi.mocked(readPlanCommand).getMockImplementation();
    if (!actual) throw new Error("Expected the reader");
    vi.mocked(readPlanCommand).mockReturnValueOnce({
      ...actual(operation, input),
      ...change,
    });
  }

  it("refuses a run command without a run", async () => {
    const subject = fixture();
    readAs("plans.pause", { ...BASE, runId: "run" }, { runId: null });
    expect(
      await failure(
        subject.operations.write("user", "plans.pause", {
          ...BASE,
          runId: "run",
        }),
      ),
    ).toBe("INVALID_REQUEST");
  });

  it("refuses a clone without a name", async () => {
    const input = { ...BASE, expectedRevision: 4, name: "C" };
    const subject = fixture();
    readAs("plans.clone", input, { name: null });
    expect(
      await failure(subject.operations.write("user", "plans.clone", input)),
    ).toBe("INVALID_REQUEST");
  });

  it("refuses a template save without a node", async () => {
    const input = { ...BASE, expectedRevision: 4, nodeId: "node", name: "T" };
    const subject = fixture();
    readAs("plans.templates.save", input, { nodeId: null });
    expect(
      await failure(
        subject.operations.write("user", "plans.templates.save", input),
      ),
    ).toBe("element_missing");
  });
});
