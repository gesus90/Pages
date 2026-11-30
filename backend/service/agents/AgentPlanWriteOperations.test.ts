import { beforeEach, describe, expect, it, vi } from "vitest";

import { requirePlanRevision } from "@/backend/database/repositories/agent/AgentPlanRepository";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  fingerprintOperation,
  StoredOperationFound,
} from "./AgentOperationRecorder";
import { readPlanWriteRequest } from "./AgentPlanOperationInput";
import { applyPlanChanges } from "./AgentPlanStructureChanges";
import { AgentPlanWriteOperations } from "./AgentPlanWriteOperations";

import type { StoredAgentOperation } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";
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

const createBase = {
  operation: "plans.create",
  operationId: "op",
  name: "New",
  workspaceId: "ws",
  changes: [],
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

describe("AgentPlanWriteOperations create", () => {
  it("creates a private plan by default", async () => {
    const { service, plans } = fixture();
    request({}, createBase);

    const response = await write(service, "plans.create");

    expect(response).toEqual({
      apiVersion: "1",
      result: {
        planId: undefined,
        changed: true,
        revision: 1,
        createdNodeIds: ["n1"],
      },
    });
    expect(plans.save).toHaveBeenCalledWith(
      "user",
      null,
      expect.objectContaining({
        name: "New",
        usage: "private",
        sharing: { operator: "or", scope: "private" },
        nodes: [],
      }),
      expect.any(Function),
    );
    expect(keys.insert).toHaveBeenCalled();
  });

  it("takes the sharing, target and one-time mark of the request", async () => {
    const { service } = fixture();
    request(
      {
        sharing: { scope: "group" },
        executionTarget: { kind: "remote" },
        oneShot: true,
      },
      createBase,
    );

    await write(service, "plans.create");

    expect(vi.mocked(applyPlanChanges).mock.calls[0]?.[0]).toMatchObject({
      usage: "workspace",
      executionTarget: { kind: "remote" },
      oneShot: true,
    });
  });

  it("inserts templates for changes that ask for one", async () => {
    const { service, templates } = fixture();
    const insert = { action: "insertTemplate", templateId: "t" };
    request({ changes: [insert, { action: "other" }] }, createBase);

    await write(service, "plans.create");

    expect(templates.insert).toHaveBeenCalledWith(
      "user",
      { planId: null, workspaceId: "ws" },
      "t",
    );
    const context = vi.mocked(applyPlanChanges).mock.calls[0]?.[2];
    expect(context?.templates?.get(insert as never)).toEqual({
      template: true,
    });
  });

  it("refuses a template change without a template service", async () => {
    const { service } = fixture({ withTemplates: false });
    request(
      { changes: [{ action: "insertTemplate", templateId: "t" }] },
      createBase,
    );

    await expect(write(service, "plans.create")).rejects.toEqual(
      operationError("INVALID_REQUEST"),
    );
  });

  it("maps a refused workspace and passes other errors on", async () => {
    const { service, plans } = fixture();
    request({}, createBase);
    plans.sources.mockRejectedValueOnce(new AgentError("plan_access_denied"));

    await expect(write(service, "plans.create")).rejects.toEqual(
      operationError("INVALID_REQUEST", { reason: "workspace_unavailable" }),
    );
    plans.sources.mockRejectedValueOnce(new AgentError("plan_conflict"));
    await expect(write(service, "plans.create")).rejects.toEqual(
      new AgentError("plan_conflict"),
    );
    plans.sources.mockRejectedValueOnce(new Error("db"));
    await expect(write(service, "plans.create")).rejects.toThrow("db");
  });
});

describe("AgentPlanWriteOperations replay", () => {
  function stored(
    req: object,
    overrides: object = {},
    result: unknown = {
      planId: "plan",
      changed: true,
      revision: 3,
      createdNodeIds: ["a", 1],
    },
  ): StoredAgentOperation {
    return {
      operation: "plans.update",
      fingerprint: fingerprintOperation(req),
      resultJson: JSON.stringify(result),
      ...overrides,
    };
  }

  it("answers a repeated call from the stored result", async () => {
    const { service } = fixture();
    keys.find.mockResolvedValue(stored(request({})));

    expect(await write(service)).toEqual({
      apiVersion: "1",
      result: {
        planId: "plan",
        changed: true,
        revision: 3,
        createdNodeIds: ["a"],
      },
    });
  });

  it("refuses another request with the same ID", async () => {
    const { service } = fixture();
    keys.find.mockResolvedValue(
      stored(request({}), { operation: "plans.create" }),
    );
    await expect(write(service)).rejects.toEqual(operationError("CONFLICT"));

    keys.find.mockResolvedValue(stored(request({}), { fingerprint: "other" }));
    await expect(write(service)).rejects.toEqual(operationError("CONFLICT"));
  });

  it("refuses a damaged stored result", async () => {
    const { service } = fixture();
    const req = request({});
    const complete = {
      planId: "p",
      changed: true,
      revision: 1,
      createdNodeIds: [],
    };

    for (const result of [
      1,
      null,
      { ...complete, planId: undefined },
      { ...complete, planId: 1 },
      { ...complete, changed: undefined },
      { ...complete, changed: "yes" },
      { ...complete, revision: undefined },
      { ...complete, revision: "1" },
      { ...complete, createdNodeIds: undefined },
      { ...complete, createdNodeIds: "a" },
    ]) {
      keys.find.mockResolvedValue(stored(req, {}, result));
      await expect(write(service)).rejects.toEqual(operationError("CONFLICT"));
    }
  });

  it("hides the result from a person who may no longer change the plan", async () => {
    const { service } = fixture({ plan: { ...view, canEdit: false } });
    keys.find.mockResolvedValue(stored(request({})));

    await expect(write(service)).rejects.toEqual(operationError("NOT_FOUND"));
  });

  it("answers from a parallel call that committed first", async () => {
    const { service, plans } = fixture();
    const req = request({});
    plans.save.mockRejectedValueOnce(new StoredOperationFound(stored(req)));
    vi.mocked(applyPlanChanges).mockReturnValue(
      double({
        plan: { name: "Changed" },
        createdNodeIds: [],
      }),
    );

    const response = await write(service);

    expect(response.result).toMatchObject({ planId: "plan" });
  });

  it("looks the stored result up after another failure", async () => {
    const { service, plans } = fixture();
    const req = request({});
    vi.mocked(applyPlanChanges).mockReturnValue(
      double({
        plan: { name: "Changed" },
        createdNodeIds: [],
      }),
    );
    plans.save.mockRejectedValue(new Error("db"));
    keys.find.mockResolvedValueOnce(null).mockResolvedValueOnce(stored(req));

    expect((await write(service)).result).toMatchObject({ planId: "plan" });

    keys.find.mockResolvedValue(null);
    await expect(write(service)).rejects.toThrow("db");
  });
});

describe("AgentPlanWriteOperations update permissions", () => {
  const forbidden = operationError("FORBIDDEN");

  it("refuses a person who cannot change the plan", async () => {
    const { service } = fixture({ plan: { ...view, canEdit: false } });
    request({});

    await expect(write(service)).rejects.toEqual(forbidden);
  });

  it("refuses teams of a plan that cannot be changed unless only teams change", async () => {
    const plan = { ...view, canEdit: false, rights: { canManageTeams: true } };
    const { service } = fixture({ plan });

    for (const overrides of [
      { name: "x" },
      { sharing: { scope: "private" } },
      { workspaceId: "same" },
      { executionTarget: {} },
      { oneShot: false },
      { changes: [{}] },
      { parameterId: "param" },
    ]) {
      request({ teams: [], ...overrides });
      await expect(write(service)).rejects.toEqual(forbidden);
    }
    request({ teams: [], workspaceId: null });
    await expect(write(service)).resolves.toBeDefined();
    request({ teams: [] });
    await expect(write(service)).resolves.toBeDefined();
    request({ teams: [] });
    const withoutRight = fixture({ plan: { ...plan, rights: {} } });
    await expect(write(withoutRight.service)).rejects.toEqual(forbidden);
    const withoutRights = fixture({ plan: { ...plan, rights: undefined } });
    await expect(write(withoutRights.service)).rejects.toEqual(forbidden);
  });

  it("refuses a stale revision with the current one", async () => {
    const { service } = fixture();
    request({ expectedRevision: 1 });

    await expect(write(service)).rejects.toEqual(
      operationError("CONFLICT", { currentRevision: 2 }),
    );
  });

  it("requires a parameter node for a parameter operation", async () => {
    const { service } = fixture();

    request({ parameterId: "param" });
    await expect(write(service)).resolves.toBeDefined();
    request({ parameterId: "missing" });
    await expect(write(service)).rejects.toEqual(operationError("NOT_FOUND"));
    request({ parameterId: "param" });
    const other = fixture({
      plan: { ...view, nodes: [{ id: "param", type: "agent" }] },
    });
    await expect(write(other.service)).rejects.toEqual(
      operationError("NOT_FOUND"),
    );
  });

  it("refuses access changes without the matching right", async () => {
    const teams = fixture({
      plan: { ...view, rights: { canChangeOwner: true } },
    });
    request({ teams: [] });
    await expect(write(teams.service)).rejects.toEqual(forbidden);

    const owner = fixture({
      plan: { ...view, rights: { canManageTeams: true } },
    });
    request({ ownerId: "new" });
    await expect(write(owner.service)).rejects.toEqual(forbidden);

    const both = fixture({ plan: { ...view, rights: undefined } });
    request({ teams: [], ownerId: "new" });
    await expect(write(both.service)).rejects.toEqual(forbidden);
  });
});

describe("AgentPlanWriteOperations saves", () => {
  it("writes the requested changes with the next revision", async () => {
    const { service, plans } = fixture({
      plan: {
        ...view,
        sharing: { operator: "or" },
        executionTarget: { kind: "local" },
        oneShot: true,
      },
    });
    request({
      name: "Renamed",
      sharing: { scope: "private" },
      executionTarget: { kind: "remote" },
      oneShot: false,
    });

    const response = await write(service);

    expect(plans.save).toHaveBeenCalledWith(
      "user",
      "plan",
      expect.objectContaining({
        name: "Renamed",
        usage: "private",
        executionTarget: { kind: "remote" },
        oneShot: false,
      }),
      expect.any(Function),
    );
    expect(response.result).toMatchObject({ revision: 3, changed: true });
  });

  it("marks a plan as one-time", async () => {
    const { service } = fixture();
    request({ oneShot: true });

    await write(service);

    expect(vi.mocked(applyPlanChanges).mock.calls[0]?.[0]).not.toHaveProperty(
      "oneShot",
    );
    expect(keys.insert).toHaveBeenCalled();
  });

  it("writes nothing for a change that matches the plan", async () => {
    const { service, plans } = fixture();
    request({});

    const response = await write(service);

    expect(plans.save).not.toHaveBeenCalled();
    expect(requirePlanRevision).toHaveBeenCalledWith("tx", "plan", 2);
    expect(response.result).toEqual({
      planId: "plan",
      changed: false,
      revision: 2,
      createdNodeIds: [],
    });
  });

  it("treats a plan without a project like any other", async () => {
    const { service, plans } = fixture({
      plan: { ...view, projectId: undefined },
    });
    request({});

    const response = await write(service);

    expect(plans.save).not.toHaveBeenCalled();
    expect(response.result).toMatchObject({ changed: false });
  });

  it("answers a lost save with the revision to read next", async () => {
    const { service, plans } = fixture();
    request({ name: "Renamed" });
    plans.save.mockRejectedValue(new AgentError("plan_conflict"));
    plans.view
      .mockResolvedValueOnce(view)
      .mockResolvedValueOnce({ ...view, revision: 5 });

    await expect(write(service)).rejects.toEqual(
      operationError("CONFLICT", { currentRevision: 5 }),
    );
  });

  it("reports a plan that vanished or other failures of a lost save", async () => {
    const { service, plans } = fixture();
    request({ name: "Renamed" });
    plans.save.mockRejectedValue(new AgentError("plan_conflict"));
    plans.view
      .mockResolvedValueOnce(view)
      .mockRejectedValueOnce(new AgentError("plan_access_denied"));
    await expect(write(service)).rejects.toEqual(operationError("NOT_FOUND"));

    plans.view
      .mockResolvedValueOnce(view)
      .mockRejectedValueOnce(new Error("db"));
    await expect(write(service)).rejects.toThrow("db");

    plans.save.mockRejectedValue(new AgentError("forbidden"));
    plans.view.mockResolvedValue(view);
    await expect(write(service)).rejects.toEqual(new AgentError("forbidden"));
  });
});
