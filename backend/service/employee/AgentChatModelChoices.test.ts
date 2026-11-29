import { expect, it, vi } from "vitest";

import {
  AgentChatModelChoices,
  chatModelLabel,
  chatModelLabels,
  isChatModelChoice,
} from "./AgentChatModelChoices";

import type { AgentChatModelChoicesDependencies } from "./AgentChatModelChoices";
import type { AgentChatModelChoice } from "@/definition/AgentChatControl";
import type { PageAgentModel } from "@/definition/PageAgent";
import type { AgentChatModelLabelDependencies } from "./AgentChatModelChoices";

const mocks = vi.hoisted(() => ({
  isPica: vi.fn(() => true),
  refusal: vi.fn((): string | null => null),
  runsProvider: vi.fn((...call: [string, string]) => call[1] === "ok"),
}));

vi.mock("@/definition/PicaModelSelection", () => ({
  isPicaModel: mocks.isPica,
}));
vi.mock("@/definition/AgentModelConsumers", () => ({
  modelConsumerRefusal: mocks.refusal,
  consumerRunsProvider: mocks.runsProvider,
}));

const employee = { userId: "u", access: "yolo" } as const;

function model(overrides: Record<string, unknown>): PageAgentModel {
  return {
    connectionId: "c1",
    model: "m1",
    name: "Name",
    provider: "anthropic",
    reasoningEfforts: ["low"],
    ...overrides,
  } as unknown as PageAgentModel;
}

it("keeps a plain text model of a connection", () => {
  expect(isChatModelChoice(model({}), employee)).toBe(true);
  expect(mocks.refusal).toHaveBeenCalledWith("employee", expect.anything(), {
    employeeAccess: "yolo",
  });
});

it("drops models without a connection or of a special kind", () => {
  expect(isChatModelChoice(model({ connectionId: undefined }), employee)).toBe(
    false,
  );
  for (const property of [
    "isSpeechOutputCapable",
    "isTranscriptionOnly",
    "isDecisionCapable",
    "isSpeechCapable",
  ])
    expect(isChatModelChoice(model({ [property]: true }), employee)).toBe(
      false,
    );
});

it("drops models Pica or the rule of agents refuses", () => {
  mocks.isPica.mockReturnValueOnce(false);
  expect(isChatModelChoice(model({}), employee)).toBe(false);
  mocks.refusal.mockReturnValueOnce("no");
  expect(isChatModelChoice(model({}), employee)).toBe(false);
});

it("lists the choices with their names and defaults", async () => {
  const models = {
    models: vi.fn(() =>
      Promise.resolve([
        model({
          modelName: "Pretty",
          connectionName: "Conn",
          catalogDefaultReasoningEffort: "low",
          contextWindow: 1000,
          aliases: ["a"],
          isFree: true,
        }),
        model({ model: "m2", connectionId: undefined }),
        model({ model: "m3" }),
      ]),
    ),
    catalogStatuses: vi.fn(),
  };

  const choices = await new AgentChatModelChoices({ models }).choices(employee);

  expect(models.models).toHaveBeenCalledWith("u");
  expect(choices).toEqual([
    {
      connectionId: "c1",
      model: "m1",
      name: "Pretty",
      connectionName: "Conn",
      provider: "anthropic",
      reasoningEfforts: ["low"],
      defaultReasoningEffort: "low",
      contextWindow: 1000,
      aliases: ["a"],
      isFree: true,
    },
    {
      connectionId: "c1",
      model: "m3",
      name: "Name",
      connectionName: "anthropic",
      provider: "anthropic",
      reasoningEfforts: ["low"],
      defaultReasoningEffort: undefined,
      contextWindow: null,
      aliases: [],
    },
  ]);
});

it("falls back to an empty connection ID when the connection vanishes after the filter", async () => {
  let reads = 0;
  const unstable = model({});
  Object.defineProperty(unstable, "connectionId", {
    get: () => {
      reads += 1;
      return reads === 1 ? "c1" : undefined;
    },
  });
  const models = {
    models: () => Promise.resolve([unstable]),
    catalogStatuses: vi.fn(),
  };

  const choices = await new AgentChatModelChoices({ models }).choices(employee);

  expect(choices[0]?.connectionId).toBe("");
});

it("names only connections an agent can run", async () => {
  const statuses = [{ provider: "ok" }, { provider: "no" }];
  const models = {
    models: vi.fn(),
    catalogStatuses: vi.fn(() => Promise.resolve(statuses)),
  };

  const result = await new AgentChatModelChoices({
    models: models as never,
  }).connections(employee);

  expect(result).toEqual([{ provider: "ok" }]);
});

const choice = {
  connectionId: "c1",
  model: "m1",
  name: "Pretty",
  provider: "anthropic",
  reasoningEfforts: ["low"],
  contextWindow: 5,
  isFree: true,
} as unknown as AgentChatModelChoice;

it("picks the choice a setting names", () => {
  const choices = new AgentChatModelChoices({
    models: {} as unknown as AgentChatModelChoicesDependencies["models"],
  });
  const setting = { connectionId: "c1", model: "m1", reasoningEffort: null };

  expect(choices.pick([choice], setting)).toBe(choice);
  expect(choices.pick([choice], { ...setting, reasoningEffort: "low" })).toBe(
    choice,
  );
  expect(
    choices.pick([choice], { ...setting, reasoningEffort: "max" }),
  ).toBeNull();
  expect(choices.pick([choice], { ...setting, model: "other" })).toBeNull();
  expect(choices.pick([choice], { ...setting, connectionId: "x" })).toBeNull();
});

it("labels a model with its choice or its ID", () => {
  const setting = { connectionId: "c1", model: "m1", reasoningEffort: "low" };

  expect(chatModelLabel(setting, [choice], true)).toEqual({
    name: "Pretty",
    provider: "anthropic",
    modelId: "m1",
    reasoningEffort: "low",
    isOverride: true,
    contextWindow: 5,
    isFree: true,
  });
  expect(chatModelLabel({ ...setting, model: "z" }, [choice], false)).toEqual({
    name: "z",
    provider: null,
    modelId: "z",
    reasoningEffort: "low",
    isOverride: false,
    contextWindow: null,
  });
  expect(
    chatModelLabel(setting, [{ ...choice, isFree: undefined }], false),
  ).not.toHaveProperty("isFree");
});

function labelDependencies(
  overrides: unknown[],
  settings: Record<string, unknown>,
): {
  dependencies: AgentChatModelLabelDependencies;
  forChat: ReturnType<typeof vi.fn>;
} {
  const forChat = vi.fn(() => Promise.resolve(overrides));
  const dependencies = {
    store: {
      chatModels: () => ({ forChat }),
      employees: () => ({
        find: (id: string) => Promise.resolve(settings[id]),
      }),
    },
    models: {
      describe: (setting: { model: string }) =>
        Promise.resolve(
          setting.model === "free"
            ? { modelName: "Free", provider: "anthropic", isFree: true }
            : { modelName: "Paid", provider: "unknown-provider" },
        ),
    },
  } as unknown as AgentChatModelLabelDependencies;
  return { dependencies, forChat };
}

it("labels the agents of a chat with their own or the chat's model", async () => {
  const { dependencies } = labelDependencies(
    [{ agentId: "a", model: "free", reasoningEffort: "high" }],
    {
      b: { model: "paid", reasoningEffort: null },
    },
  );

  const labels = await chatModelLabels(dependencies, {
    kind: "group",
    chatId: "c",
    agentIds: ["a", "b", "gone"],
  });

  expect(labels).toEqual({
    a: {
      name: "Free",
      provider: "anthropic",
      modelId: "free",
      reasoningEffort: "high",
      isOverride: true,
      contextWindow: null,
      isFree: true,
    },
    b: {
      name: "Paid",
      provider: null,
      modelId: "paid",
      reasoningEffort: null,
      isOverride: false,
      contextWindow: null,
    },
  });
});

it("reads no overrides for a chat without agents", async () => {
  const { dependencies, forChat } = labelDependencies([], {});

  expect(
    await chatModelLabels(dependencies, {
      kind: "direct",
      chatId: "c",
      agentIds: [],
    }),
  ).toEqual({});
  expect(forChat).not.toHaveBeenCalled();
});
