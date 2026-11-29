import { beforeEach, expect, it, vi } from "vitest";

import {
  AgentRecipeService,
  matchKnowledgeRecipes,
} from "./AgentRecipeService";

import type { StoredAgentRecipe } from "@/backend/database/repositories/employee/AgentRecipeRepository";
import type { AgentRecipeStepRunner } from "@/definition/AgentDreaming";

/** A partial double of a collaborator, typed as the collaborator. */
function double<T>(partial: object): T {
  return partial as T;
}

const mocks = vi.hoisted(() => ({ logged: vi.fn(), runRecipe: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("./AgentRecipeRunner", () => ({ runRecipe: mocks.runRecipe }));

beforeEach(() => {
  mocks.logged.mockReset();
  mocks.runRecipe.mockReset();
});

const runner: AgentRecipeStepRunner = {
  offers: () => "ok",
  call: async () => ({ isOk: true, result: "{}" }),
};
const now = new Date("2026-03-01T12:00:00.000Z");

function recipe(overrides: Partial<StoredAgentRecipe> = {}): StoredAgentRecipe {
  return {
    id: "r1",
    name: "report-weekly",
    kind: "flow",
    summary: "sum",
    keywords: [],
    parameters: [{ name: "who" }],
    steps: [],
    body: "guide",
    strength: 1,
    isActive: true,
    disabledReason: null,
    lastError: null,
    ...overrides,
  } as unknown as StoredAgentRecipe;
}

function setup(
  recipes: StoredAgentRecipe[] = [],
  chat?: object | null,
): {
  service: AgentRecipeService;
  store: Record<string, ReturnType<typeof vi.fn>>;
} {
  const store = {
    list: vi.fn(async () => recipes),
    active: vi.fn(async () => recipes.filter((entry) => entry.isActive)),
    recordUse: vi.fn(async () => undefined),
    recordFailure: vi.fn(async () => ({ isActive: false })),
    append: vi.fn(async () => undefined),
    prune: vi.fn(async () => undefined),
    findSession: vi.fn(async () => chat),
    isConfidential: vi.fn(async () => false),
    isConfidentialConversation: vi.fn(async () => false),
  };
  const service = new AgentRecipeService({
    store: double({
      recipes: () => ({
        list: store.list,
        active: store.active,
        recordUse: store.recordUse,
        recordFailure: store.recordFailure,
      }),
      toolUses: () => ({ append: store.append, prune: store.prune }),
      chatSessions: () => ({ find: store.findSession }),
      chats: () => ({
        isConfidential: store.isConfidential,
        isConfidentialConversation: store.isConfidentialConversation,
      }),
    }),
    now: () => now,
  });
  return { service, store };
}

const call = { tool: "t", input: "i", output: "o", isOk: true, error: null };

async function run(
  service: AgentRecipeService,
  input: unknown,
): Promise<{
  isOk: boolean;
  error: string | null;
  result: Record<string, unknown>;
}> {
  return (await service
    .tools({ agentId: "a", sessionId: "s" })
    .run(input, runner)) as never;
}

it("ranks the knowledge recipes that fit a text", () => {
  const recipes = [
    recipe({ id: "a", name: "plain", kind: "knowledge", keywords: ["deploy"] }),
    recipe({
      id: "b",
      name: "deploy-server",
      kind: "knowledge",
      keywords: ["deploy"],
      strength: 5,
    }),
    recipe({
      id: "c",
      name: "x",
      kind: "knowledge",
      keywords: ["deploy"],
      strength: 1,
    }),
    recipe({ id: "d", name: "none", kind: "knowledge", keywords: ["zzz"] }),
    recipe({ id: "e", kind: "flow", keywords: ["deploy"] }),
    recipe({
      id: "f",
      name: "w",
      kind: "knowledge",
      keywords: ["deploy"],
      strength: 9,
    }),
  ];

  const matched = matchKnowledgeRecipes(recipes, "Please DEPLOY the server");

  expect(matched.map((entry) => entry.id)).toEqual(["b", "f", "a"]);
});

it("briefs a round with listings and guides", async () => {
  const { service } = setup([
    recipe(),
    recipe({
      id: "k",
      name: "topic",
      kind: "knowledge",
      keywords: ["alpha"],
      body: "G",
    }),
  ]);

  expect(await service.brief("a", "alpha")).toEqual({
    available: [
      {
        name: "report-weekly",
        kind: "flow",
        summary: "sum",
        parameters: ["who"],
      },
      { name: "topic", kind: "knowledge", summary: "sum", parameters: ["who"] },
    ],
    knowledge: [{ name: "topic", body: "G" }],
  });
});

it("refuses an invalid input", async () => {
  const answer = await run(setup().service, { name: 3 });

  expect(answer).toMatchObject({ isOk: false, error: "INVALID_REQUEST" });
});

it("lists the active recipes without a name", async () => {
  const { service } = setup([
    recipe(),
    recipe({ name: "off", isActive: false }),
  ]);

  const answer = await run(service, {});

  expect(answer.isOk).toBe(true);
  expect(answer.result.rezepte).toHaveLength(1);
});

it("reports an unknown recipe", async () => {
  const { service } = setup([
    recipe(),
    recipe({ name: "off", isActive: false }),
  ]);

  const answer = await run(service, { name: "Missing" });

  expect(answer.error).toBe("NOT_FOUND");
  expect(answer.result.verfuegbar).toEqual(["report-weekly"]);
});

it("reports a disabled recipe", async () => {
  const { service } = setup([
    recipe({
      isActive: false,
      disabledReason: "failures" as never,
      lastError: "e",
    }),
  ]);

  const answer = await run(service, { name: "report weekly" });

  expect(answer).toMatchObject({
    error: "RECIPE_DISABLED",
    result: { grund: "failures", letzterFehler: "e" },
  });
});

it("answers a knowledge recipe with its guide and counts the use", async () => {
  const { service, store } = setup([recipe({ kind: "knowledge" })]);

  const answer = await run(service, { name: "report-weekly" });

  expect(answer.result).toMatchObject({ art: "wissen", anleitung: "guide" });
  expect(store.recordUse).toHaveBeenCalledWith("a", "r1", now.toISOString());
});

it("reports missing parameters", async () => {
  mocks.runRecipe.mockResolvedValue({ status: "missing", parameters: ["who"] });
  const { service } = setup([recipe()]);

  const answer = await run(service, {
    name: "report-weekly",
    parameter: { a: 1 },
  });

  expect(answer).toMatchObject({
    error: "INVALID_REQUEST",
    result: { fehlendeParameter: ["who"] },
  });
  expect(mocks.runRecipe).toHaveBeenCalledWith(
    expect.anything(),
    { a: 1 },
    runner,
  );
});

it("asks for the normal confirmation", async () => {
  mocks.runRecipe.mockResolvedValue({
    status: "confirmation",
    steps: [],
    step: 2,
    tool: "delete",
  });

  const answer = await run(setup([recipe()]).service, {
    name: "report-weekly",
  });

  expect(answer).toMatchObject({
    error: "CONFIRMATION_REQUIRED",
    result: { bestaetigung: { schritt: 2, werkzeug: "delete" } },
  });
});

it("counts a finished run as a use", async () => {
  mocks.runRecipe.mockResolvedValue({
    status: "done",
    steps: [],
    result: "ok",
  });
  const { service, store } = setup([recipe()]);

  const answer = await run(service, { name: "report-weekly" });

  expect(answer).toMatchObject({ isOk: true, result: { ergebnis: "ok" } });
  expect(store.recordUse).toHaveBeenCalledTimes(1);
});

it("records a failed run and reports the switch-off", async () => {
  mocks.runRecipe.mockResolvedValue({
    status: "failed",
    steps: [],
    step: 1,
    tool: "t",
    error: "BOOM",
  });
  const { service, store } = setup([recipe()]);

  const answer = await run(service, { name: "report-weekly" });

  expect(answer).toMatchObject({
    error: "RECIPE_FAILED",
    result: { ausgeschaltet: true },
  });
  expect(store.recordFailure).toHaveBeenCalledWith(
    "a",
    "r1",
    expect.objectContaining({ error: "t: BOOM" }),
  );

  store.recordFailure.mockResolvedValue({ isActive: true });
  expect(
    (await run(service, { name: "report-weekly" })).result.ausgeschaltet,
  ).toBe(false);
});

it("does not blame the recipe for a step limit", async () => {
  mocks.runRecipe.mockResolvedValue({
    status: "failed",
    steps: [],
    step: 1,
    tool: "t",
    error: "STEP_LIMIT",
  });
  const { service, store } = setup([recipe()]);

  const answer = await run(service, { name: "report-weekly" });

  expect(answer.result.ausgeschaltet).toBe(false);
  expect(store.recordFailure).not.toHaveBeenCalled();
});

async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

it("notes calls of a direct chat unless it is confidential", async () => {
  const { service, store } = setup([], { kind: "direct", chatId: "p" });
  const tools = service.tools({ agentId: "a", sessionId: "s" });

  tools.note(call);
  tools.note(call);
  await settled();

  expect(store.isConfidential).toHaveBeenCalledTimes(1);
  expect(store.append).toHaveBeenCalledTimes(2);

  store.isConfidential.mockResolvedValue(true);
  const hidden = service.tools({ agentId: "a", sessionId: "s" });
  hidden.note(call);
  await settled();

  expect(store.append).toHaveBeenCalledTimes(2);
});

it("notes nothing for a group in confidence or an unknown session", async () => {
  const group = setup([], { kind: "group", chatId: "g" });
  group.store.isConfidentialConversation.mockResolvedValue(true);
  group.service.tools({ agentId: "a", sessionId: "s" }).note(call);
  const unknown = setup([], null);
  unknown.service.tools({ agentId: "a", sessionId: "s" }).note(call);
  await settled();

  expect(group.store.isConfidentialConversation).toHaveBeenCalledWith("a", "g");
  expect(group.store.append).not.toHaveBeenCalled();
  expect(unknown.store.append).not.toHaveBeenCalled();
});

it("logs a failing record", async () => {
  const { service, store } = setup([], { kind: "group", chatId: "g" });
  store.append.mockRejectedValue(new Error("db"));

  service.tools({ agentId: "a", sessionId: "s" }).note(call);
  await settled();

  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

it("prunes old calls every 200 calls", async () => {
  const { service, store } = setup([], { kind: "group", chatId: "g" });
  const tools = service.tools({ agentId: "a", sessionId: "s" });

  for (let index = 0; index < 200; index += 1) tools.note(call);
  await settled();
  await settled();

  expect(store.prune).toHaveBeenCalledTimes(1);
  expect(store.prune).toHaveBeenCalledWith("a", "2026-01-30 12:00:00");
});

it("uses the system clock without a given one", async () => {
  const store = {
    recipes: () => ({
      recordUse: vi.fn(async () => undefined),
      list: async () => [recipe({ kind: "knowledge" })],
    }),
  };
  const service = new AgentRecipeService({ store: store as never });

  const answer = await service
    .tools({ agentId: "a", sessionId: "s" })
    .run({ name: "report-weekly" }, runner);

  expect(answer.isOk).toBe(true);
});
