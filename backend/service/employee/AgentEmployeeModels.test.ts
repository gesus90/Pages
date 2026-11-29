import { beforeEach, expect, it, vi } from "vitest";

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";

import { AgentEmployeeModels } from "./AgentEmployeeModels";

import type { AgentEmployeeSettings } from "@/definition/AgentEmployee";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const mocks = vi.hoisted(() => ({
  connectionModels: vi.fn(),
  connectionCatalogStatuses: vi.fn(),
  resolveAgentAssignment: vi.fn(),
  resolveAgentAssignmentFor: vi.fn(),
  modelConsumerRefusal: vi.fn(),
  catalogModelChoice: vi.fn(),
  isApiProvider: vi.fn(),
}));

vi.mock("../agents/AgentConnectionModels", () => ({
  connectionModels: mocks.connectionModels,
  connectionCatalogStatuses: mocks.connectionCatalogStatuses,
}));
vi.mock("../agents/AgentAssignmentResolution", () => ({
  resolveAgentAssignment: mocks.resolveAgentAssignment,
  resolveAgentAssignmentFor: mocks.resolveAgentAssignmentFor,
}));
vi.mock("@/definition/AgentModelConsumers", () => ({
  modelConsumerRefusal: mocks.modelConsumerRefusal,
}));
vi.mock("@/definition/AgentModelChoice", () => ({
  catalogModelChoice: mocks.catalogModelChoice,
}));
vi.mock("@/definition/AgentConnection", () => ({
  isApiProvider: mocks.isApiProvider,
}));

const settings = stub<AgentEmployeeSettings>({
  connectionId: "c1",
  model: "m1",
  access: "read_only",
});
const assignment = { connection: { id: "c1", provider: "p" }, model: "m1" };

const actor = { userId: "u1", isActive: true };

interface Doubles {
  readonly models: AgentEmployeeModels;
  readonly connections: object;
}

function setup(
  options: {
    models?: object[];
    connection?: object | null;
    accounts?: object[];
  } = {},
): Doubles {
  const find = vi.fn(async () => ({ models: options.models ?? [] }));
  const connections = {
    catalogs: () => ({ find }),
    find: vi.fn(async () => options.connection ?? null),
  };
  const models = new AgentEmployeeModels(
    stub({
      connections,
      authorization: {
        snapshot: vi.fn(async () => ({
          accounts: options.accounts ?? [actor],
        })),
      },
      groups: { findIdsByMember: vi.fn(async () => ["g1"]) },
    }),
  );
  return { models, connections };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolveAgentAssignment.mockResolvedValue(assignment);
  mocks.resolveAgentAssignmentFor.mockResolvedValue(assignment);
  mocks.modelConsumerRefusal.mockReturnValue(null);
  mocks.catalogModelChoice.mockReturnValue({ id: "choice" });
});

it("lists models and catalog statuses for the viewer", async () => {
  const { models, connections } = setup();
  mocks.connectionModels.mockResolvedValue(["model"]);
  mocks.connectionCatalogStatuses.mockResolvedValue(["status"]);

  expect(await models.models("u1")).toEqual(["model"]);
  expect(await models.catalogStatuses("u1")).toEqual(["status"]);
  expect(mocks.connectionModels).toHaveBeenCalledWith(connections, {
    actor,
    groupIds: ["g1"],
  });
});

it("refuses an unknown or inactive account", async () => {
  await expect(
    setup({ accounts: [] }).models.models("u1"),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    setup({ accounts: [{ userId: "u1", isActive: false }] }).models.models(
      "u1",
    ),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("allows a model of the employee rule", async () => {
  const { models } = setup({ models: [{ id: "m1", isFree: true }] });

  expect(await models.requireAllowed("u1", settings)).toBe(assignment);
  expect(mocks.modelConsumerRefusal).toHaveBeenCalledWith(
    "employee",
    { id: "choice", isFree: true },
    { employeeAccess: "read_only" },
  );
});

it("refuses a model the employee rule refuses", async () => {
  mocks.modelConsumerRefusal.mockReturnValue("noTools");
  const { models } = setup({ models: [] });

  await expect(models.requireAllowed("u1", settings)).rejects.toMatchObject({
    code: "modelNotAllowed",
  });
  expect(mocks.modelConsumerRefusal).toHaveBeenCalledWith(
    "employee",
    { provider: "p", model: "m1" },
    { employeeAccess: "read_only" },
  );
});

it("maps a refused assignment and passes other errors on", async () => {
  const { models } = setup();
  mocks.resolveAgentAssignmentFor.mockRejectedValueOnce(
    new AgentExecutionError("connectionUnavailable"),
  );
  await expect(models.requireAllowed("u1", settings)).rejects.toMatchObject({
    code: "modelNotAllowed",
  });
  const failure = new Error("boom");
  mocks.resolveAgentAssignmentFor.mockRejectedValueOnce(failure);
  await expect(models.requireAllowed("u1", settings)).rejects.toBe(failure);
});

it("resolves the stored choice", async () => {
  const { models } = setup({ models: [{ id: "m1" }] });

  expect(await models.resolve(settings)).toBe(assignment);
});

it("passes other errors of the resolution on", async () => {
  const failure = new Error("boom");
  mocks.resolveAgentAssignment.mockRejectedValueOnce(failure);

  await expect(setup().models.resolve(settings)).rejects.toBe(failure);
});

it("reports a gone connection as unavailable", async () => {
  mocks.resolveAgentAssignment.mockRejectedValue(
    new AgentExecutionError("modelUnavailable"),
  );

  await expect(setup().models.resolve(settings)).rejects.toMatchObject({
    code: "unavailable",
  });
});

it.each([
  [null, false],
  [{ isActive: false, provider: "cli", cliLoggedInAt: null }, false],
  [{ isActive: true, provider: "api", cliLoggedInAt: null }, true],
  [{ isActive: true, provider: "cli", cliLoggedInAt: "now" }, false],
])("reads the login of connection %j", async (connection, isApi) => {
  mocks.resolveAgentAssignment.mockRejectedValue(
    new AgentExecutionError("connectionUnavailable"),
  );
  mocks.isApiProvider.mockReturnValue(isApi);

  await expect(
    setup({ connection }).models.resolve(settings),
  ).rejects.toMatchObject({ code: "unavailable" });
});

it("asks for a login of a CLI connection", async () => {
  mocks.resolveAgentAssignment.mockRejectedValue(
    new AgentExecutionError("connectionUnavailable"),
  );
  mocks.isApiProvider.mockReturnValue(false);

  await expect(
    setup({
      connection: { isActive: true, provider: "cli", cliLoggedInAt: null },
    }).models.resolve(settings),
  ).rejects.toMatchObject({ message: "unavailable" });
});

it("finds the fastest reasoning effort of a model", async () => {
  const lists = (reasoningEfforts?: string[]): AgentEmployeeModels =>
    setup({ models: [{ id: "m1", reasoningEfforts }] }).models;

  expect(
    await lists(["high", "low", "minimal"]).fastestReasoningEffort(
      assignment as never,
    ),
  ).toBe("minimal");
  expect(
    await lists(["high"]).fastestReasoningEffort(assignment as never),
  ).toBeNull();
  expect(await lists().fastestReasoningEffort(assignment as never)).toBeNull();
  expect(
    await setup().models.fastestReasoningEffort(assignment as never),
  ).toBeNull();
});

it("describes an agent's model", async () => {
  const connection = { id: "c1", provider: "p" };
  const free = setup({
    connection,
    models: [{ id: "m1", name: "Model", isFree: true }],
  });
  const paid = setup({
    connection,
    models: [{ id: "m1", name: "Model", isFree: false }],
  });

  expect(await free.models.describe(settings)).toEqual({
    modelName: "Model",
    provider: "p",
    isFree: true,
  });
  expect(await paid.models.describe(settings)).toEqual({
    modelName: "Model",
    provider: "p",
  });
  expect(await setup({ connection }).models.describe(settings)).toEqual({
    modelName: "m1",
    provider: "p",
  });
  expect(await setup().models.describe(settings)).toEqual({
    modelName: "m1",
    provider: null,
  });
});
