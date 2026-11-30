import { beforeEach, describe, expect, it, vi } from "vitest";

import { withReadScope } from "@/backend/database/ReadScope";
import { AgentError } from "@/backend/error/AgentErrors";
import { claudeRunUsage } from "@/definition/ClaudeUsageSummary";

import { withAgentTodos } from "./AgentPlanAgentTodoService";
import { requirePlanModelResources } from "./AgentPlanModel";
import { withPlanProgress } from "./AgentPlanProgressView";
import {
  findPlanRun,
  readAuthorizedPlanRun,
  requirePlanRunResourceAccess,
  withClaudeRunUsage,
} from "./AgentPlanRunReader";
import { withInvocationViews } from "./invocation/AgentPlanInvocationViews";
import { withRunCommand } from "./runs/RunCommandView";
import type { Mock } from "vitest";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock("@/backend/database/ReadScope", () => ({
  withReadScope: vi.fn((action: () => unknown) => action()),
}));
vi.mock("@/definition/ClaudeUsageSummary", () => ({
  claudeRunUsage: vi.fn(() => "usage"),
}));
vi.mock("@/backend/agents/AgentPlanRunResources", () => ({
  allRunAssetReferences: vi.fn(() => ["asset"]),
}));
vi.mock("@/definition/AgentPlanTeam", () => ({
  isPlanAdministrator: vi.fn((plan: { isAdmin?: boolean }) => plan.isAdmin),
}));
vi.mock("./runs/RunCommandView", () => ({
  withRunCommand: vi.fn((engine, run) => ({ ...run, command: true })),
}));
vi.mock("./AgentPlanAgentTodoService", () => ({
  withAgentTodos: vi.fn((run) => run),
}));
vi.mock("./AgentPlanProgressView", () => ({
  withPlanProgress: vi.fn(async (run) => run),
}));
vi.mock("./AgentPlanModel", () => ({
  requirePlanModelResources: vi.fn(async () => {}),
}));
vi.mock("./invocation/AgentPlanInvocationViews", () => ({
  withInvocationViews: vi.fn(async (dependencies, userId, run) => run),
}));

const run = { id: "run", planId: "plan", userId: "owner" };
const resources = {
  projectId: "project",
  stepTickets: {},
  workspaceIds: ["w1", "w2"],
  taskIds: ["t1", "t2"],
  ticketIds: ["t2", "t3"],
  wikiIds: ["p1"],
  ticketAssets: [],
};

type Doubles = Record<string, Record<string, Mock>>;

function dependenciesOf(overrides: object = {}): Doubles {
  return {
    runs: {
      find: vi.fn(async () => run),
      ownership: vi.fn(),
      resources: vi.fn(async () => resources),
    },
    access: { require: vi.fn(async () => ({ rights: {} })) },
    profiles: {},
    workspaces: { requireAccess: vi.fn(async () => {}) },
    tasks: { requireReadable: vi.fn(async () => {}) },
    parameters: {
      requireWiki: vi.fn(async () => {}),
      requireTicketAssets: vi.fn(async () => {}),
    },
    ...overrides,
  };
}

const denied = new AgentError("plan_access_denied");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("findPlanRun", () => {
  it("returns the stored run or null", async () => {
    const dependencies = dependenciesOf();
    expect(await findPlanRun(dependencies as never, "u", "run")).toBe(run);
    dependencies.runs.find.mockResolvedValue(null);
    expect(await findPlanRun(dependencies as never, "u", "run")).toBeNull();
  });

  it("rethrows other errors", async () => {
    const dependencies = dependenciesOf();
    dependencies.runs.find.mockRejectedValue(new Error("db"));
    await expect(findPlanRun(dependencies as never, "u", "r")).rejects.toThrow(
      "db",
    );
    dependencies.runs.find.mockRejectedValue(new AgentError("plan_conflict"));
    await expect(findPlanRun(dependencies as never, "u", "r")).rejects.toEqual(
      new AgentError("plan_conflict"),
    );
  });

  it("tells only the owner that a record is damaged", async () => {
    const unreadable = new AgentError("plan_run_unreadable");
    const dependencies = dependenciesOf();
    dependencies.runs.find.mockRejectedValue(unreadable);
    dependencies.runs.ownership.mockResolvedValue({
      userId: "u",
      planId: "plan",
    });

    await expect(findPlanRun(dependencies as never, "u", "r")).rejects.toBe(
      unreadable,
    );
    expect(dependencies.access.require).toHaveBeenCalledWith("u", "plan");

    await expect(
      findPlanRun(dependencies as never, "other", "r"),
    ).rejects.toEqual(denied);
    dependencies.runs.ownership.mockResolvedValue(null);
    await expect(findPlanRun(dependencies as never, "u", "r")).rejects.toEqual(
      denied,
    );
  });
});

describe("readAuthorizedPlanRun", () => {
  it("refuses a missing run", async () => {
    const dependencies = dependenciesOf();
    dependencies.runs.find.mockResolvedValue(null);

    await expect(
      readAuthorizedPlanRun(dependencies as never, "owner", "run"),
    ).rejects.toEqual(denied);
  });

  it("refuses a reader who may not read the run", async () => {
    const dependencies = dependenciesOf();

    await expect(
      readAuthorizedPlanRun(dependencies as never, "other", "run"),
    ).rejects.toEqual(denied);
  });

  it("lets owners, administrators and readers of all runs in", async () => {
    for (const [userId, plan] of [
      ["owner", { rights: {} }],
      ["other", { isAdmin: true }],
      ["other", { rights: { canReadAllRuns: true } }],
    ] as const) {
      const dependencies = dependenciesOf();
      dependencies.access.require.mockResolvedValue(plan);

      await expect(
        readAuthorizedPlanRun(dependencies as never, userId, "run"),
      ).resolves.toMatchObject({ id: "run", command: true });
    }
    expect(withReadScope).toHaveBeenCalledTimes(3);
  });

  it("checks the resources unless the reader reads all runs", async () => {
    const dependencies = dependenciesOf();
    await readAuthorizedPlanRun(dependencies as never, "owner", "run");
    expect(dependencies.tasks.requireReadable).toHaveBeenCalled();

    const reader = dependenciesOf();
    reader.access.require.mockResolvedValue(
      double({ rights: { canReadAllRuns: true } }),
    );
    await readAuthorizedPlanRun(reader as never, "owner", "run");
    expect(reader.tasks.requireReadable).not.toHaveBeenCalled();
  });

  it("adds progress, scope, remote progress, todos and usage", async () => {
    const live = [{ id: "live" }];
    const dependencies = dependenciesOf({
      stepProgress: { listForRun: vi.fn(async () => live) },
      workGate: { withProgress: vi.fn(async () => ({ ...run, scoped: true })) },
      remoteExecution: {
        requireRead: vi.fn(async () => {}),
        withProgress: vi.fn(async (value: object) => ({
          ...value,
          remote: true,
        })),
      },
      agentTodos: { listForRun: vi.fn(async () => new Map([["a", []]])) },
      usage: { listRunUsage: vi.fn(async () => ["row"]) },
      engine: { commandReceipt: vi.fn() },
    });

    const view = await readAuthorizedPlanRun(
      dependencies as never,
      "owner",
      "run",
    );

    expect(withPlanProgress).toHaveBeenCalledWith(
      run,
      expect.objectContaining({ projectId: "project", live }),
    );
    expect(withAgentTodos).toHaveBeenCalledWith(
      expect.objectContaining({ scoped: true, remote: true }),
      new Map([["a", []]]),
    );
    expect(withRunCommand).toHaveBeenCalledWith(
      dependencies.engine,
      expect.objectContaining({ claudeUsage: "usage" }),
    );
    expect(view).toMatchObject({ command: true, claudeUsage: "usage" });
    expect(withInvocationViews).toHaveBeenCalled();
  });
});

describe("requirePlanRunResourceAccess", () => {
  it("checks every resource once", async () => {
    const dependencies = dependenciesOf();

    await requirePlanRunResourceAccess(dependencies as never, "u", {
      resources: resources as never,
      ticketAssets: [{ id: "asset" }] as never,
    });

    expect(requirePlanModelResources).toHaveBeenCalledWith({}, "u", resources);
    expect(dependencies.workspaces.requireAccess).toHaveBeenCalledWith(
      "u",
      "w2",
      "project",
    );
    expect(
      dependencies.tasks.requireReadable.mock.calls.map((c) => c[1]),
    ).toEqual(["t1", "t2", "t3"]);
    expect(dependencies.parameters.requireWiki).toHaveBeenCalledWith("u", "p1");
    expect(dependencies.parameters.requireTicketAssets).toHaveBeenCalled();
  });

  it("uses the workspace catalog and filters unregistered remote workspaces", async () => {
    const requireRead = vi.fn(async () => {});
    const catalog = {
      requireAccess: vi.fn(async () => {}),
      registeredIds: vi.fn(async () => new Set(["w1"])),
    };
    const dependencies = dependenciesOf({
      workspaceCatalog: catalog,
      remoteExecution: { requireRead },
    });

    await requirePlanRunResourceAccess(dependencies as never, "u", {
      resources: double({ ...resources, remoteWorkspaceIds: ["w1", "w9"] }),
      ticketAssets: [],
    });

    expect(catalog.requireAccess).toHaveBeenCalledTimes(2);
    expect(dependencies.workspaces.requireAccess).not.toHaveBeenCalled();
    expect(requireRead).toHaveBeenCalledWith(
      "u",
      expect.objectContaining({ remoteWorkspaceIds: ["w1"] }),
    );
    expect(dependencies.parameters.requireTicketAssets).not.toHaveBeenCalled();
  });

  it("keeps every remote workspace without a catalog", async () => {
    const requireRead = vi.fn(async () => {});
    const dependencies = dependenciesOf({ remoteExecution: { requireRead } });

    await requirePlanRunResourceAccess(dependencies as never, "u", {
      resources: double({ ...resources, remoteWorkspaceIds: ["w9"] }),
      ticketAssets: [],
    });

    expect(requireRead).toHaveBeenCalledWith(
      "u",
      expect.objectContaining({ remoteWorkspaceIds: ["w9"] }),
    );
  });
});

describe("withClaudeRunUsage", () => {
  it("adds the accounting when it is available", async () => {
    const usage = { listRunUsage: vi.fn(async () => ["row"]) };

    expect(await withClaudeRunUsage(double({ usage }), run as never)).toEqual({
      ...run,
      claudeUsage: "usage",
    });
    expect(claudeRunUsage).toHaveBeenCalledWith(run, ["row"]);
    expect(await withClaudeRunUsage(double({}), run as never)).toBe(run);
  });
});
