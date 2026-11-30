import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { readPlanWriteRequest } from "./AgentPlanOperationInput";
import { applyPlanChanges } from "./AgentPlanStructureChanges";
import { AgentPlanWriteOperations } from "./AgentPlanWriteOperations";

import type { AgentPlanWriteOperation } from "@/definition/AgentPlanOperations";
import type { PagesAgentWriteResponse } from "@/definition/PagesAgentWrites";
import type { Mock } from "vitest";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

const keys = vi.hoisted(() => ({
  find: vi.fn(),
  insert: vi.fn(async () => {}),
}));

vi.mock("@/backend/database/repositories/agent/AgentPlanRepository", () => ({
  requirePlanRevision: vi.fn(async () => {}),
}));
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {
      public find = keys.find;
      public insert = keys.insert;
    },
  }),
);
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanOperationInput", () => ({ readPlanWriteRequest: vi.fn() }));
vi.mock("./AgentPlanStructureChanges", () => ({ applyPlanChanges: vi.fn() }));
vi.mock("./PageAgentOperationDefinition", () => ({
  toSharing: vi.fn((sharing: { scope: string }) => ({ scope: sharing.scope })),
}));

const view = {
  id: "plan",
  name: "Plan",
  workspaceId: "ws",
  projectId: "proj",
  usage: "workspace",
  revision: 2,
  ownerId: "owner",
  canEdit: true,
  rights: {},
  globals: {},
  nodes: [{ id: "param", type: "parameter" }],
  edges: [],
};

const updateBase = {
  operation: "plans.update",
  operationId: "op",
  planId: "plan",
  expectedRevision: 2,
  name: null,
  sharing: null,
  workspaceId: undefined,
  executionTarget: undefined,
  oneShot: undefined,
  changes: [],
  parameterId: null,
  teams: undefined,
  ownerId: undefined,
};

function request(overrides: object, base: object = updateBase): object {
  const value = { ...base, ...overrides };
  vi.mocked(readPlanWriteRequest).mockReturnValue(value as never);
  return value;
}

interface Fixture {
  readonly service: AgentPlanWriteOperations;
  readonly plans: Record<string, Mock>;
  readonly templates: Record<string, Mock>;
  readonly database: Record<string, Mock>;
}

type Journal = (transaction: unknown) => Promise<void>;

function fixture(
  options: {
    plan?: object;
    withTemplates?: boolean;
    withAccess?: boolean;
    withSettings?: boolean;
  } = {},
): Fixture {
  const {
    plan = view,
    withTemplates = true,
    withAccess = true,
    withSettings = true,
  } = options;
  const plans: Record<string, Mock> = {
    view: vi.fn(async () => plan),
    agents: vi.fn(),
    save: vi.fn(
      async (
        userId: string,
        planId: string,
        input: object,
        journal?: Journal,
      ) => {
        await journal?.("tx");
      },
    ),
    workspaces: vi.fn(async () => [
      { id: "ws", projectId: "proj" },
      { id: "same", projectId: "proj" },
      { id: "other", projectId: "elsewhere" },
    ]),
    sources: vi.fn(async () => ({ agents: ["agent"], models: ["model"] })),
  };
  if (withAccess)
    plans.changeAccess = vi.fn(
      async (userId: string, planId: string, input: { journal: Journal }) => {
        await input.journal("tx");
      },
    );
  if (withSettings)
    plans.saveSettings = vi.fn(
      async (
        userId: string,
        planId: string,
        input: { access: { journal: Journal } },
      ) => {
        await input.access.journal("tx");
      },
    );
  const templates = { insert: vi.fn(async () => ({ template: true })) };
  const database = {
    transaction: vi.fn(async (action: (t: unknown) => unknown) => action("tx")),
  };
  const service = new AgentPlanWriteOperations({
    database: double(database),
    plans: double(plans),
    templates: withTemplates ? double(templates) : undefined,
  });
  return { service, plans, templates, database };
}

function write(
  service: AgentPlanWriteOperations,
  operation = "plans.update",
): Promise<PagesAgentWriteResponse> {
  return service.write("user", operation as AgentPlanWriteOperation, {});
}

function operationError(code: string, details?: object): AgentOperationError {
  return new AgentOperationError(code as never, details as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  keys.find.mockResolvedValue(null);
  vi.mocked(applyPlanChanges).mockImplementation((plan) => ({
    plan,
    createdNodeIds: ["n1"],
  }));
});

describe("AgentPlanWriteOperations workspaces", () => {
  it("stays in the current workspace", async () => {
    const { service, plans } = fixture();
    request({ workspaceId: "ws" });

    await write(service);
    request({ workspaceId: null, name: "Renamed" });
    await write(service);

    expect(plans.workspaces).not.toHaveBeenCalled();
  });

  it("moves within the project of the plan", async () => {
    const { service, plans } = fixture();
    request({ workspaceId: "same" });

    await write(service);

    expect(plans.save).toHaveBeenCalledWith(
      "user",
      "plan",
      expect.objectContaining({ workspaceId: "same", projectId: "proj" }),
      expect.any(Function),
    );
  });

  it("refuses an unavailable workspace", async () => {
    const { service } = fixture();
    request({ workspaceId: "gone" });

    await expect(write(service)).rejects.toEqual(
      operationError("INVALID_REQUEST", { reason: "workspace_unavailable" }),
    );
  });

  it("lets only the owner move to another project", async () => {
    request({ workspaceId: "other" });
    await expect(write(fixture().service)).rejects.toEqual(
      operationError("FORBIDDEN"),
    );

    const owner = fixture();
    await expect(
      owner.service.write("owner", "plans.update", {}),
    ).resolves.toBeDefined();
    expect(owner.plans.save).toHaveBeenCalledWith(
      "owner",
      "plan",
      expect.objectContaining({ projectId: "elsewhere" }),
      expect.any(Function),
    );
  });
});

describe("AgentPlanWriteOperations access changes", () => {
  const rights = { canManageTeams: true, canChangeOwner: true };
  const withRights = (options: object = {}): Fixture =>
    fixture({ plan: { ...view, rights }, ...options });

  it("refuses without an access writer", async () => {
    const { service } = withRights({ withAccess: false });
    request({ teams: [] });

    await expect(write(service)).rejects.toEqual(
      operationError("INVALID_REQUEST"),
    );
  });

  it("changes only the owner of an unchanged graph", async () => {
    const { service, plans } = withRights();
    request({ ownerId: "new" });

    const response = await write(service);

    expect(plans.changeAccess).toHaveBeenCalledWith(
      "user",
      "plan",
      expect.objectContaining({ revision: 2, ownerId: "new" }),
    );
    expect(plans.save).not.toHaveBeenCalled();
    expect(response.result).toMatchObject({ revision: 3 });
  });

  it("saves graph and teams together through the settings", async () => {
    const { service, plans } = withRights();
    request({ teams: [], name: "Renamed" });

    const response = await write(service);

    expect(plans.saveSettings).toHaveBeenCalledWith(
      "user",
      "plan",
      expect.objectContaining({
        plan: expect.objectContaining({ name: "Renamed" }) as object,
        access: expect.objectContaining({ revision: 2, teams: [] }) as object,
      }),
    );
    expect(response.result).toMatchObject({ revision: 4 });
  });

  it("saves the graph and then the teams without settings", async () => {
    const { service, plans } = withRights({ withSettings: false });
    request({ teams: [], name: "Renamed" });

    const response = await write(service);

    expect(plans.save).toHaveBeenCalledWith("user", "plan", expect.anything());
    expect(plans.changeAccess).toHaveBeenCalledWith(
      "user",
      "plan",
      expect.objectContaining({ revision: 3 }),
    );
    expect(response.result).toMatchObject({ revision: 4 });
  });

  it("maps a conflict of an access write and passes other errors on", async () => {
    const { service, plans } = withRights();
    request({ ownerId: "new" });
    plans.changeAccess.mockRejectedValueOnce(new AgentError("plan_conflict"));
    plans.view
      .mockResolvedValueOnce({ ...view, rights })
      .mockResolvedValueOnce({ ...view, revision: 7 });

    await expect(write(service)).rejects.toEqual(
      operationError("CONFLICT", { currentRevision: 7 }),
    );

    plans.changeAccess.mockRejectedValueOnce(new AgentError("forbidden"));
    await expect(write(service)).rejects.toEqual(new AgentError("forbidden"));
    plans.changeAccess.mockRejectedValueOnce(new Error("db"));
    await expect(write(service)).rejects.toThrow("db");
  });

  it("changes teams of a plan that only a project manager manages", async () => {
    const { service, plans } = fixture({
      plan: { ...view, canEdit: false, rights: { canManageTeams: true } },
    });
    request({ teams: [] });

    await write(service);

    expect(plans.changeAccess).toHaveBeenCalled();
  });
});
