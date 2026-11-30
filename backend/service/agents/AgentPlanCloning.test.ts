import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { readPlanInput } from "@/backend/agents/AgentPlanInput";
import { requireCloneablePlan } from "@/backend/agents/AgentPlanCloneShape";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import { AgentPlanCloning } from "./AgentPlanCloning";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentPlan, AgentPlanView } from "@/definition/AgentPlan";
import type { AgentPlanCloneReceipt } from "@/definition/AgentPlanClone";
import type { AgentPlanTeam } from "@/definition/AgentPlanTeam";
import type { AgentWorkspaceChoice } from "@/definition/AgentWorkspace";
import type { AgentPlanCloneInput } from "./AgentPlanClone";

const audit = vi.hoisted(() => ({ append: vi.fn(async () => {}) }));

vi.mock("@/backend/database/repositories/agent/AgentPlanRepository", () => ({
  requirePlanRevision: vi.fn(async () => {}),
}));
vi.mock(
  "@/backend/database/repositories/agent/AgentPlanAuditRepository",
  () => ({
    AgentPlanAuditRepository: class {
      public append = audit.append;
    },
  }),
);
vi.mock("./AgentPlanCloneReferences", () => ({
  AgentPlanCloneReferences: class {
    /** Hands the plan on unchanged. */
    public async prepare<T>(plan: T): Promise<T> {
      return plan;
    }
  },
}));
vi.mock("@/backend/agents/AgentPlanInput", async (original) => {
  const actual = await original<{ readPlanInput: typeof readPlanInput }>();
  return { ...actual, readPlanInput: vi.fn(actual.readPlanInput) };
});
vi.mock("@/backend/agents/AgentPlanCloneShape", async (original) => {
  const actual = await original<{
    requireCloneablePlan: typeof requireCloneablePlan;
  }>();
  return {
    ...actual,
    requireCloneablePlan: vi.fn(actual.requireCloneablePlan),
  };
});

/** The cloning reads a few methods of each collaborator; a fake provides those. */
function fake<T>(parts: object): T {
  return parts as T;
}

const RAW_PLAN = {
  id: "source",
  ownerId: "owner",
  departmentId: "d",
  name: "Source",
  workspaceId: "ws",
  usage: "private",
  globals: {},
  nodes: [
    {
      id: "a",
      type: "agent",
      x: 0,
      y: 0,
      agentId: "agent",
      personalAgentId: null,
      instruction: "Do",
      completion: "report",
      bindings: {},
    },
  ],
  edges: [],
};

function workspace(
  id: string,
  overrides: Partial<AgentWorkspaceChoice> = {},
): AgentWorkspaceChoice {
  return {
    id,
    name: id,
    path: `/${id}`,
    projectId: "project",
    projectName: "Project",
    github: null,
    isUsable: true,
    reason: null,
    ...overrides,
  };
}

function source(overrides: Partial<AgentPlanView> = {}): AgentPlanView {
  return {
    ...emptyAgentPlan(),
    id: "source",
    name: "Source",
    ownerId: "owner",
    projectId: "project",
    workspaceId: "ws",
    revision: 3,
    canEdit: true,
    projectName: "Project",
    github: null,
    ...overrides,
  };
}

const TRANSACTION: DatabaseTransaction = {
  query: async () => [],
  execute: async () => {},
};

interface TeamFact {
  readonly projectId: string | null;
  readonly departmentIds: readonly string[];
  readonly departmentId: string | null;
}

type RequireCall = (user: string, id: string) => Promise<AgentPlanView>;
type SaveCall = (
  plan: AgentPlan,
  isNew: boolean,
  journal?: (transaction: DatabaseTransaction) => Promise<void>,
) => Promise<void>;
type ValidateCall = (
  teams: readonly AgentPlanTeam[],
  project: string,
) => Promise<void>;

interface Fixture {
  readonly cloning: AgentPlanCloning;
  readonly require: Mock<RequireCall>;
  readonly save: Mock<SaveCall>;
  readonly team: Mock<() => Promise<TeamFact>>;
  readonly validateTeams: Mock<ValidateCall>;
  readonly resolve: Mock<() => Promise<object>>;
  readonly catalogResolve: Mock<() => Promise<object>>;
  readonly saved: AgentPlan[];
}

function fixture(
  options: {
    readonly view?: AgentPlanView;
    readonly choices?: readonly AgentWorkspaceChoice[];
    readonly catalog?: boolean;
    readonly raw?: unknown;
    readonly remoteTargets?: boolean;
  } = {},
): Fixture {
  const saved: AgentPlan[] = [];
  const require = vi.fn<RequireCall>(async () => options.view ?? source());
  const save = vi.fn<SaveCall>(async (plan, isNew, journal) => {
    saved.push(plan);
    await journal?.(TRANSACTION);
  });
  const team = vi.fn<() => Promise<TeamFact>>(async () => ({
    projectId: null,
    departmentIds: [],
    departmentId: "dep",
  }));
  const validateTeams = vi.fn<ValidateCall>(async () => {});
  const choices = options.choices ?? [workspace("ws")];
  const resolve = vi.fn<() => Promise<object>>(async () => ({}));
  const catalogResolve = vi.fn<() => Promise<object>>(async () => ({}));
  const list = vi.fn(async () => [{ workspaceId: "remote-ws" }]);
  const cloning = new AgentPlanCloning(
    fake({
      plans: {
        cloneSource: async () => options.raw ?? RAW_PLAN,
        save,
      },
      access: { require, team, validateTeams },
      workspaces: { choices: async () => choices, resolve },
      ...(options.catalog
        ? {
            workspaceCatalog: {
              choices: async () => choices,
              resolve: catalogResolve,
            },
          }
        : {}),
      ...(options.remoteTargets ? { remoteTargets: { list } } : {}),
    }),
  );
  return {
    cloning,
    require,
    save,
    team,
    validateTeams,
    resolve,
    catalogResolve,
    saved,
  };
}

const INPUT: AgentPlanCloneInput = { expectedRevision: 3, name: "Copy" };

async function failureCode(action: Promise<unknown>): Promise<string> {
  try {
    await action;
  } catch (error: unknown) {
    if (error instanceof AgentError) return error.code;
    throw error;
  }
  return "none";
}

beforeEach(() => {
  audit.append.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("AgentPlanCloning.clone", () => {
  it("stores a copy and reports it in the journal", async () => {
    const subject = fixture();
    const receipts: AgentPlanCloneReceipt[] = [];
    const id = await subject.cloning.clone(
      "user",
      "source",
      INPUT,
      async (transaction, planId, receipt) => {
        receipts.push(receipt);
      },
    );
    expect(subject.saved[0]).toMatchObject({
      id,
      name: "Copy",
      ownerId: "user",
      departmentId: "dep",
      projectId: "project",
      revision: 1,
      usage: "private",
    });
    expect(subject.saved[0]?.teams).toHaveLength(1);
    expect(receipts).toEqual([
      {
        planId: id,
        revision: 1,
        sourcePlanId: "source",
        sourceRevision: 3,
        workspaceId: "ws",
        adjustments: [],
      },
    ]);
    expect(audit.append).not.toHaveBeenCalled();
  });

  it("works without a journal and defaults an empty name", async () => {
    const subject = fixture({ view: source({ name: "N".repeat(200) }) });
    await subject.cloning.clone("user", "source", { ...INPUT, name: "  " });
    expect(subject.saved[0]?.name).toBe(
      `Kopie von ${"N".repeat(110)}`.slice(0, 120),
    );
  });

  it("copies a team-less person without a department", async () => {
    const subject = fixture();
    subject.team.mockResolvedValue({
      projectId: null,
      departmentIds: [],
      departmentId: null,
    });
    await subject.cloning.clone("user", "source", INPUT);
    expect(subject.saved[0]).toMatchObject({ departmentId: null, teams: [] });
  });
});

describe("AgentPlanCloning.clone adjustments", () => {
  it("names a newer source revision in the receipt", async () => {
    const subject = fixture();
    const receipts: AgentPlanCloneReceipt[] = [];
    await subject.cloning.clone(
      "user",
      "source",
      { ...INPUT, expectedRevision: 1 },
      async (transaction, id, receipt) => {
        receipts.push(receipt);
      },
    );
    expect(receipts[0]?.adjustments).toEqual([
      { code: "source_revision_updated" },
    ]);
  });

  it.each([
    ["an unknown field", { ...RAW_PLAN, unknown: 1 }],
    [
      "a closing Git node",
      {
        ...RAW_PLAN,
        nodes: [
          ...RAW_PLAN.nodes,
          {
            id: "closeout",
            type: "git_closeout",
            x: 0,
            y: 0,
            name: "n",
            checkCommand: "c",
            timeoutSeconds: 5,
            bindings: {},
          },
        ],
      },
    ],
  ])("cleans %s and says so", async (name, raw) => {
    const subject = fixture({ raw });
    const receipts: AgentPlanCloneReceipt[] = [];
    await subject.cloning.clone(
      "user",
      "source",
      INPUT,
      async (transaction, id, receipt) => {
        receipts.push(receipt);
      },
    );
    expect(receipts[0]?.adjustments).toContainEqual({
      code: "legacy_form_cleaned",
    });
  });
});

describe("AgentPlanCloning.clone refusals", () => {
  it("refuses a source with credential-shaped text", async () => {
    const subject = fixture({
      raw: { ...RAW_PLAN, name: "api_key=abcdef1234567890" },
    });
    expect(
      await failureCode(subject.cloning.clone("user", "source", INPUT)),
    ).toBe("credentials_in_text");
  });

  it("refuses a source in an unsupported form", async () => {
    const subject = fixture({ raw: { ...RAW_PLAN, nodes: "x" } });
    expect(
      await failureCode(subject.cloning.clone("user", "source", INPUT)),
    ).toBe("plan_schema_unsupported");
  });

  it("passes on an unexpected failure of the reader and of the shape check", async () => {
    const subject = fixture();
    vi.mocked(readPlanInput).mockImplementationOnce(() => {
      throw new Error("reader");
    });
    expect(
      await failureCode(subject.cloning.clone("user", "source", INPUT)),
    ).toBe("clone_failed");
    vi.mocked(requireCloneablePlan).mockImplementationOnce(() => {
      throw new Error("shape");
    });
    expect(
      await failureCode(subject.cloning.clone("user", "source", INPUT)),
    ).toBe("clone_failed");
  });
});

describe("failure mapping", () => {
  async function codeFor(error: unknown): Promise<string> {
    const subject = fixture();
    subject.require.mockRejectedValue(error);
    return failureCode(subject.cloning.clone("user", "source", INPUT));
  }

  it.each([
    ["plan_access_denied", "source_not_visible"],
    ["plan_invalid", "clone_request_invalid"],
    ["plan_running", "plan_running"],
  ] as const)("maps %s to %s", async (code, expected) => {
    expect(await codeFor(new AgentError(code))).toBe(expected);
  });

  it("maps an execution error and the operation errors", async () => {
    expect(await codeFor(new AgentExecutionError("credentialsInText"))).toBe(
      "credentials_in_text",
    );
    expect(await codeFor(new AgentExecutionError("timeout"))).toBe(
      "clone_failed",
    );
    expect(await codeFor(new AgentOperationError("FORBIDDEN"))).toBe(
      "forbidden",
    );
    expect(
      await codeFor(
        new AgentOperationError("INVALID_REQUEST", { reason: "plan_running" }),
      ),
    ).toBe("plan_running");
    expect(
      await codeFor(
        new AgentOperationError("INVALID_REQUEST", { reason: "graph_invalid" }),
      ),
    ).toBe("clone_request_invalid");
    expect(await codeFor(new AgentOperationError("INVALID_REQUEST"))).toBe(
      "clone_request_invalid",
    );
    expect(await codeFor(new Error("other"))).toBe("clone_failed");
  });
});

describe("storing", () => {
  it("tries again with fresh access when the source changed meanwhile", async () => {
    const subject = fixture();
    subject.save.mockRejectedValueOnce(new AgentError("plan_conflict"));
    await subject.cloning.clone("user", "source", INPUT);
    expect(subject.save).toHaveBeenCalledTimes(2);
  });

  it("numbers the name of a copy whose name is taken", async () => {
    const subject = fixture();
    subject.save.mockRejectedValueOnce(new AgentError("plan_name_taken"));
    subject.save.mockRejectedValueOnce(new AgentError("plan_name_taken"));
    const receipts: AgentPlanCloneReceipt[] = [];
    await subject.cloning.clone(
      "user",
      "source",
      { ...INPUT, name: "N".repeat(120) },
      async (transaction, id, receipt) => {
        receipts.push(receipt);
      },
    );
    expect(subject.save).toHaveBeenCalledTimes(3);
    const last = subject.save.mock.calls[2]?.[0];
    expect(last.name).toBe(`${"N".repeat(118)} 3`);
    expect(receipts[0]?.adjustments).toEqual([{ code: "name_suffixed" }]);
  });

  it("passes on any other failure of the save", async () => {
    const subject = fixture();
    subject.save.mockRejectedValueOnce(new AgentError("plan_running"));
    expect(
      await failureCode(subject.cloning.clone("user", "source", INPUT)),
    ).toBe("plan_running");
    subject.save.mockRejectedValueOnce(new Error("db"));
    expect(
      await failureCode(subject.cloning.clone("user", "source", INPUT)),
    ).toBe("clone_failed");
  });
});
