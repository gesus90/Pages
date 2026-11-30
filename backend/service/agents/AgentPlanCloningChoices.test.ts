import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { emptyAgentPlan } from "@/definition/AgentPlan";

import { AgentPlanCloning } from "./AgentPlanCloning";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentPlan, AgentPlanView } from "@/definition/AgentPlan";
import type { AgentPlanCloneReceipt } from "@/definition/AgentPlanClone";
import type {
  AgentPlanRightsView,
  AgentPlanTeam,
} from "@/definition/AgentPlanTeam";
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

function rights(isAdministrator: boolean): AgentPlanRightsView {
  return {
    canRead: true,
    canEdit: true,
    canRun: true,
    canManageTeams: true,
    canChangeOwner: isAdministrator,
    canDelete: true,
    isAdministrator,
    isAdminAccess: false,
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

describe("workspace choice", () => {
  const options = [
    workspace("other"),
    workspace("ws"),
    workspace("foreign", { projectId: "elsewhere" }),
    workspace("broken", { isUsable: false }),
  ];

  it("prefers the requested workspace", async () => {
    const subject = fixture({ choices: options });
    const receipts: AgentPlanCloneReceipt[] = [];
    await subject.cloning.clone(
      "user",
      "source",
      { ...INPUT, workspaceId: "other" },
      async (transaction, id, receipt) => {
        receipts.push(receipt);
      },
    );
    expect(receipts[0]?.workspaceId).toBe("other");
    expect(receipts[0]?.adjustments).toEqual([]);
    expect(subject.resolve).toHaveBeenCalledTimes(1);
    expect(subject.resolve).toHaveBeenCalledWith("user", "other", "project");
  });

  it("replaces a workspace that cannot be resolved", async () => {
    const subject = fixture({ choices: options });
    subject.resolve.mockRejectedValueOnce(
      new AgentError("workspace_unavailable"),
    );
    const receipts: AgentPlanCloneReceipt[] = [];
    await subject.cloning.clone(
      "user",
      "source",
      INPUT,
      async (transaction, id, receipt) => {
        receipts.push(receipt);
      },
    );
    expect(receipts[0]?.workspaceId).toBe("other");
    expect(receipts[0]?.adjustments).toEqual([{ code: "workspace_replaced" }]);
  });

  it("refuses when no workspace is usable and passes on other failures", async () => {
    const none = fixture({
      choices: [workspace("x", { projectId: "elsewhere" })],
    });
    expect(await failureCode(none.cloning.clone("user", "source", INPUT))).toBe(
      "workspace_unavailable",
    );
    const broken = fixture({ choices: options });
    broken.resolve.mockRejectedValue(new Error("disk"));
    expect(
      await failureCode(broken.cloning.clone("user", "source", INPUT)),
    ).toBe("clone_failed");
  });

  it("resolves through the catalog when there is one", async () => {
    const subject = fixture({ catalog: true });
    await subject.cloning.clone("user", "source", INPUT);
    expect(subject.catalogResolve).toHaveBeenCalledWith("user", {
      workspaceId: "ws",
    });
    expect(subject.resolve).not.toHaveBeenCalled();
  });
});

describe("execution target", () => {
  const remote = { kind: "remote", workspaceId: "remote-ws" } as const;

  async function targetOf(
    fixtureOptions: Parameters<typeof fixture>[0],
    input: AgentPlanCloneInput = INPUT,
  ): Promise<unknown> {
    const subject = fixture(fixtureOptions);
    await subject.cloning.clone("user", "source", input);
    return subject.saved[0]?.executionTarget;
  }

  it("sends a copy into a remote workspace to that workspace", async () => {
    expect(
      await targetOf({
        choices: [workspace("ws", { kind: "remote" })],
        catalog: true,
      }),
    ).toEqual({ kind: "remote", workspaceId: "ws" });
  });

  it("runs a replaced workspace locally", async () => {
    expect(
      await targetOf({
        view: source({ executionTarget: remote, workspaceId: "gone" }),
        choices: [workspace("ws")],
      }),
    ).toBeUndefined();
  });

  it("keeps an authorized remote target and drops others", async () => {
    expect(
      await targetOf({
        view: source({ executionTarget: remote }),
        remoteTargets: true,
      }),
    ).toEqual(remote);
    expect(
      await targetOf({ view: source({ executionTarget: remote }) }),
    ).toBeUndefined();
    expect(
      await targetOf({
        view: source({
          executionTarget: { kind: "remote", workspaceId: "else" },
        }),
        remoteTargets: true,
      }),
    ).toBeUndefined();
    expect(
      await targetOf({ view: source({ executionTarget: { kind: "local" } }) }),
    ).toBeUndefined();
  });

  it("prefers the target of the request", async () => {
    expect(
      await targetOf(
        { remoteTargets: true },
        { ...INPUT, executionTarget: remote },
      ),
    ).toEqual(remote);
  });
});

describe("ownership and teams", () => {
  const team = {
    kind: "group",
    targetId: "g",
    canRead: false,
    canEdit: false,
    canRun: true,
  } as const;

  it("refuses an owner choice of a person who is no administrator", async () => {
    const subject = fixture({ view: source({ rights: rights(false) }) });
    expect(
      await failureCode(
        subject.cloning.clone("user", "source", { ...INPUT, ownerId: "new" }),
      ),
    ).toBe("forbidden");
    expect(
      await failureCode(
        fixture().cloning.clone("user", "source", { ...INPUT, ownerId: "new" }),
      ),
    ).toBe("forbidden");
  });

  it("lets an administrator choose the owner and records it", async () => {
    const subject = fixture({ view: source({ rights: rights(true) }) });
    await subject.cloning.clone("user", "source", { ...INPUT, ownerId: "new" });
    expect(subject.saved[0]?.ownerId).toBe("new");
    expect(subject.team).toHaveBeenCalledWith("new", null);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "owner_changed",
        details: { from: "user", to: "new" },
      }),
    );
  });

  it("refuses an owner without access and passes on other failures", async () => {
    const subject = fixture({ view: source({ rights: rights(true) }) });
    subject.team.mockResolvedValueOnce({
      projectId: null,
      departmentIds: [],
      departmentId: null,
    });
    subject.team.mockRejectedValueOnce(new AgentError("plan_access_denied"));
    expect(
      await failureCode(
        subject.cloning.clone("user", "source", { ...INPUT, ownerId: "new" }),
      ),
    ).toBe("plan_owner_invalid");
    subject.team.mockResolvedValueOnce({
      projectId: null,
      departmentIds: [],
      departmentId: null,
    });
    subject.team.mockRejectedValueOnce(new Error("db"));
    expect(
      await failureCode(
        subject.cloning.clone("user", "source", { ...INPUT, ownerId: "new" }),
      ),
    ).toBe("clone_failed");
  });

  it("validates, normalizes and records explicit teams", async () => {
    const subject = fixture();
    await subject.cloning.clone("user", "source", {
      ...INPUT,
      teams: [team, team, { ...team, targetId: "d", kind: "department" }],
    });
    expect(subject.validateTeams).toHaveBeenCalledWith(
      expect.any(Array),
      "project",
    );
    expect(subject.saved[0]?.teams).toEqual([
      { ...team, canRead: true },
      { ...team, targetId: "d", kind: "department", canRead: true },
    ]);
    expect(subject.saved[0]?.departmentId).toBe("d");
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: "teams_changed" }),
    );
  });

  it("copies without a department when the explicit teams name none", async () => {
    const subject = fixture();
    await subject.cloning.clone("user", "source", { ...INPUT, teams: [team] });
    expect(subject.saved[0]?.departmentId).toBeNull();
  });
});
