import { beforeEach, expect, it, vi } from "vitest";

import {
  DECISION_SIMULATION_CONNECTION,
  DECISION_SIMULATION_MODEL,
  findDecisionModel,
  isTextModelSelection,
  listDecisionModels,
} from "./ChatDecisionModels";

import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { PageAgentModel } from "@/definition/PageAgent";

const canUseAgentConnection = vi.hoisted(() => vi.fn());

vi.mock("../agents/AgentConnectionAccess", () => ({ canUseAgentConnection }));
vi.mock("@/definition/AgentModelChoice", () => ({
  catalogModelChoice: (
    connection: { id: string },
    model: { id: string },
  ): PageAgentModel =>
    ({
      id: `${connection.id}:${model.id}`,
      connectionId: connection.id,
      model: model.id,
      isChatCapable: false,
    }) as unknown as PageAgentModel,
}));
vi.mock("@/definition/AgentModelConsumers", () => ({
  consumerModels: (consumer: string, entries: unknown) => {
    void consumer;
    return entries;
  },
}));
vi.mock("@/definition/ConversationDecision", () => ({
  isDecisionModel: (model: { isDecision?: boolean }) =>
    model.isDecision === true,
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

interface Connection {
  readonly id: string;
  readonly provider: string;
  readonly isActive: boolean;
  readonly hasApiKey: boolean;
}

function connectionOf(
  id: string,
  overrides: Partial<Connection> = {},
): Connection {
  return {
    id,
    provider: "openrouter",
    isActive: true,
    hasApiKey: true,
    ...overrides,
  };
}

function repositoryOf(
  connections: readonly Connection[],
  models: readonly { id: string; isDecision?: boolean }[] = [],
): AgentConnectionRepository {
  return doubleOf<AgentConnectionRepository>({
    list: async () => connections,
    find: async (id: string) =>
      connections.find((entry) => entry.id === id) ?? null,
    catalogs: () => ({ find: async () => ({ models }) }),
  });
}

const viewer = doubleOf<AgentViewer>({});

beforeEach(() => {
  canUseAgentConnection.mockReset();
  canUseAgentConnection.mockResolvedValue(true);
});

it("lists decision models of usable OpenRouter connections", async () => {
  const connections = repositoryOf(
    [
      connectionOf("a"),
      connectionOf("off", { isActive: false }),
      connectionOf("nokey", { hasApiKey: false }),
      connectionOf("other", { provider: "codex" }),
    ],
    [{ id: "d", isDecision: true }, { id: "t" }],
  );
  const models = await listDecisionModels(
    { connections, isSimulation: false },
    null,
  );
  expect(models).toEqual([
    {
      id: "a:d",
      connectionId: "a",
      model: "d",
      isChatCapable: undefined,
      isDecisionCapable: true,
    },
  ]);
  expect(canUseAgentConnection).not.toHaveBeenCalled();
});

it("skips connections the viewer may not use", async () => {
  canUseAgentConnection.mockResolvedValue(false);
  const connections = repositoryOf(
    [connectionOf("a")],
    [{ id: "d", isDecision: true }],
  );
  expect(
    await listDecisionModels({ connections, isSimulation: false }, viewer),
  ).toEqual([]);
});

it("lists the simulation last", async () => {
  const connections = repositoryOf(
    [connectionOf("a")],
    [{ id: "d", isDecision: true }],
  );
  const models = await listDecisionModels(
    { connections, isSimulation: true },
    viewer,
  );
  expect(models.map(({ connectionId }) => connectionId)).toEqual([
    "a",
    DECISION_SIMULATION_CONNECTION,
  ]);
  expect(models[1]).toMatchObject({
    model: DECISION_SIMULATION_MODEL,
    isSimulation: true,
    isDecisionCapable: true,
  });
});

it("finds the entry of a saved choice", () => {
  const models = [
    doubleOf<PageAgentModel>({ connectionId: "a", model: "m1" }),
    doubleOf<PageAgentModel>({ connectionId: "a", model: "m2" }),
  ];
  const selection = { connectionId: "a", model: "m2", reasoningEffort: null };
  expect(findDecisionModel(models, selection)).toBe(models[1]);
  expect(
    findDecisionModel(models, { ...selection, connectionId: "b" }),
  ).toBeNull();
  expect(findDecisionModel(models, { ...selection, model: "m3" })).toBeNull();
  expect(findDecisionModel(models, null)).toBeNull();
});

it("tells whether a saved choice is a text model", async () => {
  const connections = repositoryOf(
    [connectionOf("or"), connectionOf("cx", { provider: "codex" })],
    [{ id: "dec", isDecision: true }, { id: "txt" }],
  );
  const choose = (
    connectionId: string,
    model: string,
    reasoningEffort: string | null = null,
  ): Promise<boolean> =>
    isTextModelSelection(
      connections,
      doubleOf({ connectionId, model, reasoningEffort }),
    );

  expect(await choose("or", "dec", "high")).toBe(true);
  expect(await choose(DECISION_SIMULATION_CONNECTION, "x")).toBe(false);
  expect(await choose("gone", "x")).toBe(false);
  expect(await choose("cx", "x")).toBe(true);
  expect(await choose("or", "txt")).toBe(true);
  expect(await choose("or", "dec")).toBe(false);
  expect(await choose("or", "unlisted")).toBe(false);
});
