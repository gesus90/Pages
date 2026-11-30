import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import { AgentPlanCommandOperations } from "./AgentPlanCommandOperations";
import { fingerprintOperation } from "./AgentOperationRecorder";
import { readPlanCommand } from "./AgentPlanCommandInput";

import type { Mock } from "vitest";
import type {
  Database,
  DatabaseTransaction,
} from "@/backend/database/Database";
import type { AgentPlanRun, AgentPlanView } from "@/definition/AgentPlan";
import type { AgentPlanCommandOperation } from "@/definition/AgentPlanOperations";
import type { AgentPlanService } from "./AgentPlanService";
import type { AgentPlanTemplateService } from "./AgentPlanTemplateService";

vi.mock("./AgentPlanWorkspaceLockCommands", () => ({
  AgentPlanWorkspaceLockCommands: class {},
}));
vi.mock("./AgentPlanTemplateCommands", () => ({
  AgentPlanTemplateCommands: class {},
}));
vi.mock("./AgentPlanControlViews", () => ({
  readPlanControlEntry: vi.fn(async () => ({ status: "idle" })),
}));

/** The commands read a few methods of each collaborator; a fake provides those. */
function fake<T>(parts: object): T {
  return parts as T;
}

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

interface Stored {
  readonly operation: string;
  readonly fingerprint: string;
  readonly resultJson: string;
}

interface Fixture {
  readonly operations: AgentPlanCommandOperations;
  readonly store: Map<string, Stored>;
  readonly plans: { readonly view: Mock<() => Promise<AgentPlanView>> };
  readonly keep: Mock<(...args: unknown[]) => Promise<boolean>>;
  readonly templates: {
    readonly list: Mock<() => Promise<readonly { id: string }[]>>;
  };
  readonly transaction: DatabaseTransaction;
}

function fixture(
  options: { readonly view?: AgentPlanView; readonly run?: AgentPlanRun } = {},
): Fixture {
  const store = new Map<string, Stored>();
  const transaction: DatabaseTransaction = {
    query: async (statement, parameters) => {
      const entry = store.get(String(parameters?.operation_id));
      return entry
        ? [[entry.fingerprint, entry.operation, entry.resultJson]]
        : [];
    },
    execute: async (statement, parameters) => {
      store.set(String(parameters?.operation_id), {
        fingerprint: String(parameters?.fingerprint),
        operation: String(parameters?.operation),
        resultJson: String(parameters?.result_json),
      });
    },
  };
  const database = fake<Pick<Database, "transaction">>({
    transaction: async (work: (t: DatabaseTransaction) => Promise<unknown>) =>
      work(transaction),
  });
  const run = options.run ?? runOf();
  const keep = vi.fn(async () => true);
  const plans = {
    view: vi.fn(async () => options.view ?? planView()),
    keep,
    run: vi.fn(async () => run),
    controlRun: vi.fn(async () => run),
  };
  const templates = { list: vi.fn(async () => [{ id: "template" }]) };
  return {
    operations: new AgentPlanCommandOperations({
      database,
      plans: fake<AgentPlanService>(plans),
      templates: fake<AgentPlanTemplateService>(templates),
    }),
    store,
    plans,
    keep,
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

interface Seed {
  readonly operation: AgentPlanCommandOperation;
  readonly input: Record<string, unknown>;
  readonly result: unknown;
  readonly stored?: {
    readonly operation?: string;
    readonly fingerprint?: string;
  };
}

/** Stores a result as an earlier call of the same request would have. */
function seed(subject: Fixture, entry: Seed): void {
  const request = readPlanCommand(entry.operation, entry.input);
  subject.store.set(request.operationId, {
    fingerprint: entry.stored?.fingerprint ?? fingerprintOperation(request),
    operation: entry.stored?.operation ?? entry.operation,
    resultJson:
      typeof entry.result === "string"
        ? entry.result
        : JSON.stringify(entry.result),
  });
}

describe("completed elsewhere", () => {
  const input = { ...BASE, expectedRevision: 4 };
  const keepSeed = (revision: number): Seed => ({
    operation: "plans.keep",
    input,
    result: { planId: "plan", revision },
  });

  it("answers with the result that committed first", async () => {
    const subject = fixture();
    subject.keep.mockImplementation(async (...args: unknown[]) => {
      seed(subject, keepSeed(7));
      const change: unknown = args[2];
      if (typeof change === "object" && change !== null && "journal" in change)
        await Promise.resolve(
          typeof change.journal === "function"
            ? change.journal(subject.transaction)
            : undefined,
        );
      return true;
    });
    expect(
      await subject.operations.write("user", "plans.keep", input),
    ).toMatchObject({ revision: 7 });
  });

  it("answers with a result stored while a failed change was running", async () => {
    const subject = fixture();
    subject.keep.mockImplementation(async () => {
      seed(subject, keepSeed(8));
      throw new Error("response lost");
    });
    expect(
      await subject.operations.write("user", "plans.keep", input),
    ).toMatchObject({ revision: 8 });
  });

  it("passes on a failure nobody completed", async () => {
    const subject = fixture();
    subject.keep.mockRejectedValue(new Error("storage"));
    await expect(
      subject.operations.write("user", "plans.keep", input),
    ).rejects.toThrow("storage");
  });
});

describe("replay", () => {
  const input = { ...BASE, expectedRevision: 4 };
  const result = { planId: "plan", revision: 4 };

  it("refuses an operation ID used for another request", async () => {
    const other = fixture();
    seed(other, {
      operation: "plans.keep",
      input,
      result,
      stored: { operation: "plans.delete" },
    });
    expect(
      await failure(other.operations.write("user", "plans.keep", input)),
    ).toBe("CONFLICT");
    const changed = fixture();
    seed(changed, {
      operation: "plans.keep",
      input,
      result,
      stored: { fingerprint: "other" },
    });
    expect(
      await failure(changed.operations.write("user", "plans.keep", input)),
    ).toBe("CONFLICT");
  });

  it("checks the right to give the command again", async () => {
    const subject = fixture({ view: planView({ canEdit: false }) });
    seed(subject, { operation: "plans.keep", input, result });
    expect(
      await failure(subject.operations.write("user", "plans.keep", input)),
    ).toBe("FORBIDDEN");
  });

  it.each([
    ["not an object", "5"],
    ["null", "null"],
    ["without a plan", { revision: 4 }],
    ["with a plan that is no text", { planId: 5, revision: 4 }],
    ["without a revision", { planId: "plan" }],
    ["with a revision that is no number", { planId: "plan", revision: "4" }],
  ])("refuses a stored result %s", async (name, stored) => {
    const subject = fixture();
    seed(subject, { operation: "plans.keep", input, result: stored });
    expect(
      await failure(subject.operations.write("user", "plans.keep", input)),
    ).toBe("CONFLICT");
  });

  it("ignores stored fields of the wrong type", async () => {
    const subject = fixture();
    seed(subject, {
      operation: "plans.keep",
      input,
      result: {
        planId: "plan",
        revision: 4,
        runId: 5,
        templateId: 5,
        sourcePlanId: 5,
        sourceRevision: "x",
        workspaceId: 5,
      },
    });
    const answer = await subject.operations.write("user", "plans.keep", input);
    expect(answer).not.toHaveProperty("runId");
    expect(answer).not.toHaveProperty("sourcePlanId");
  });
});

describe("replay of stored results", () => {
  const input = { ...BASE, expectedRevision: 4 };

  it("reads the run and the receipt of a stored start", async () => {
    const subject = fixture();
    seed(subject, {
      operation: "plans.play",
      input: BASE,
      result: {
        planId: "plan",
        revision: 4,
        runId: "run",
        command: {
          id: "c",
          runId: "run",
          action: "start",
          status: "applied",
          acceptedAt: "2026-01-01T00:00:00Z",
        },
      },
    });
    expect(
      await subject.operations.write("user", "plans.play", BASE),
    ).toMatchObject({ runId: "run", command: { id: "c" } });
  });

  it("reads the copy details of a stored clone while the copy is editable", async () => {
    const subject = fixture();
    const clone = { ...input, name: "C" };
    seed(subject, {
      operation: "plans.clone",
      input: clone,
      result: {
        planId: "copy",
        revision: 1,
        sourcePlanId: "plan",
        sourceRevision: 4,
        workspaceId: "ws",
        adjustments: [{ code: "name_suffixed", nodeId: "n" }],
      },
    });
    expect(
      await subject.operations.write("user", "plans.clone", clone),
    ).toMatchObject({
      sourceRevision: 4,
      workspaceId: "ws",
      adjustments: [{ code: "name_suffixed", nodeId: "n" }],
    });
    subject.plans.view.mockResolvedValue(planView({ canEdit: false }));
    expect(
      await failure(subject.operations.write("user", "plans.clone", clone)),
    ).toBe("NOT_FOUND");
  });

  it("reads a stored template while it is still listed", async () => {
    const subject = fixture();
    const save = { ...input, nodeId: "node", name: "T" };
    seed(subject, {
      operation: "plans.templates.save",
      input: save,
      result: { planId: "plan", revision: 4, templateId: "template" },
    });
    expect(
      await subject.operations.write("user", "plans.templates.save", save),
    ).toMatchObject({ templateId: "template" });
    subject.templates.list.mockResolvedValue([]);
    expect(
      await failure(
        subject.operations.write("user", "plans.templates.save", save),
      ),
    ).toBe("NOT_FOUND");
  });

  it("refuses the run of a stored result that is not the person's", async () => {
    const subject = fixture({ run: runOf({ userId: "someone" }) });
    seed(subject, {
      operation: "plans.play",
      input: BASE,
      result: { planId: "plan", revision: 4, runId: "run" },
    });
    expect(
      await failure(subject.operations.write("user", "plans.play", BASE)),
    ).toBe("NOT_FOUND");
  });
});

describe("replayed rejections", () => {
  const issues = [{ nodeId: "n", port: null, problem: "remoteModel" }];

  async function replayed(
    operation: "plans.play" | "plans.clone",
    stored: Record<string, unknown>,
    planId = "plan",
  ): Promise<string> {
    const subject = fixture();
    const input =
      operation === "plans.play"
        ? { ...BASE }
        : { ...BASE, expectedRevision: 4, name: "C" };
    seed(subject, {
      operation,
      input,
      result: { planId, revision: 4, ...stored },
    });
    return failure(subject.operations.write("user", operation, input));
  }

  it("translates a refused start", async () => {
    expect(
      await replayed("plans.play", { rejection: "plan_running" }),
    ).not.toBe("none");
  });

  it("reports the findings of a refused start", async () => {
    expect(
      await replayed("plans.play", { rejection: "plan_invalid", issues }),
    ).toBe("graph_invalid");
    expect(
      await replayed("plans.play", {
        rejection: "plan_invalid",
        issues,
        issueDetailsFiltered: true,
      }),
    ).toBe("graph_invalid");
  });

  it.each([
    ["an unknown code", { rejection: "no_such_code" }],
    ["findings of another code", { rejection: "plan_running", issues }],
    ["malformed findings", { rejection: "plan_invalid", issues: [{}] }],
    [
      "a filter flag that is no boolean",
      { rejection: "plan_invalid", issues, issueDetailsFiltered: "yes" },
    ],
  ])("refuses a stored rejection with %s", async (name, stored) => {
    expect(await replayed("plans.play", stored)).toBe("CONFLICT");
  });

  it("refuses a rejection of another command or another plan", async () => {
    expect(await replayed("plans.clone", { rejection: "plan_running" })).toBe(
      "CONFLICT",
    );
    expect(
      await replayed("plans.play", { rejection: "plan_running" }, "other"),
    ).toBe("CONFLICT");
  });
});
