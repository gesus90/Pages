import { expect, it, vi } from "vitest";

import { curateRecipes } from "./AgentDreamRecipes";

import type { StoredAgentRecipe } from "@/backend/database/repositories/employee/AgentRecipeRepository";
import type { AgentRecipeCurationInput } from "./AgentDreamRecipes";

const mocks = vi.hoisted(() => ({
  checkRecipeDraft: vi.fn(),
  recipeName: vi.fn((raw: string) => raw),
}));

vi.mock("./AgentRecipeRules", () => ({
  checkRecipeDraft: mocks.checkRecipeDraft,
  recipeName: mocks.recipeName,
}));

const now = new Date("2026-06-01T00:00:00Z");

/** Casts a partial test double to the type the code under test expects. */
function stub<T>(value: unknown): T {
  return value as T;
}

function recipe(
  name: string,
  overrides: Partial<StoredAgentRecipe> = {},
): StoredAgentRecipe {
  return {
    id: `id-${name}`,
    agentId: "a",
    name,
    kind: "knowledge",
    summary: "",
    keywords: [],
    parameters: [],
    steps: [],
    body: "",
    evidence: "",
    confirmedOn: "2026-05-30",
    strength: 2,
    useCount: 5,
    lastUsedAt: null,
    isActive: true,
    disabledReason: null,
    failureStreak: 0,
    lastError: null,
    origin: "manual",
    createdAt: "2026-01-01 00:00:00",
    ...overrides,
  };
}

function setup(
  initial: readonly StoredAgentRecipe[],
  answer: Partial<AgentRecipeCurationInput["answer"]> = {},
  createId?: () => string,
): {
  input: AgentRecipeCurationInput;
  remove: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
} {
  let stored = [...initial];
  const remove = vi.fn(async (_: string, ids: string[]) => {
    stored = stored.filter((entry) => !ids.includes(entry.id));
  });
  const update = vi.fn(async () => undefined);
  const insert = vi.fn(async () => undefined);
  const input = stub<AgentRecipeCurationInput>({
    store: {
      recipes: () => ({
        list: async () => stored,
        remove,
        update,
        insert,
      }),
      toolUses: () => ({ toolNames: async () => ["tool"] }),
    },
    agentId: "a",
    answer: { recipes: [], dropRecipes: [], ...answer },
    today: "2026-06-01",
    now,
    ...(createId ? { createId } : {}),
  });
  return { input, remove, update, insert };
}

const valid = (name: string): { isValid: true; content: { name: string } } => ({
  isValid: true,
  content: { name },
});

it("drops named recipes and ignores unknown names", async () => {
  const { input, remove } = setup([recipe("x")], {
    dropRecipes: ["x", "missing"],
  });

  const log = await curateRecipes(input);

  expect(remove).toHaveBeenCalledWith("a", ["id-x"]);
  expect(log).toEqual([{ kind: "recipeDropped", text: "x (verworfen)" }]);
});

it("skips invalid drafts", async () => {
  mocks.checkRecipeDraft.mockReturnValueOnce({ isValid: false });
  const { input, insert } = setup([], { recipes: [stub<never>({})] });

  expect(await curateRecipes(input)).toEqual([]);
  expect(insert).not.toHaveBeenCalled();
});

it("updates an existing recipe and strengthens it", async () => {
  mocks.checkRecipeDraft.mockReturnValueOnce(valid("x"));
  const { input, update } = setup([recipe("x", { strength: 2 })], {
    recipes: [stub<never>({})],
  });

  const log = await curateRecipes(input);

  expect(update).toHaveBeenCalledWith(
    "a",
    "id-x",
    { name: "x", strength: 3 },
    { reactivate: true },
  );
  expect(log).toEqual([{ kind: "recipeUpdated", text: "x" }]);
});

it("creates a recipe with a given id", async () => {
  mocks.checkRecipeDraft.mockReturnValueOnce(valid("n"));
  const { input, insert } = setup(
    [],
    { recipes: [stub<never>({})] },
    () => "new",
  );

  const log = await curateRecipes(input);

  expect(insert).toHaveBeenCalledWith({
    name: "n",
    id: "new",
    agentId: "a",
    origin: "dream",
  });
  expect(log).toEqual([{ kind: "recipeCreated", text: "n" }]);
});

it("creates a recipe with a generated id", async () => {
  mocks.checkRecipeDraft.mockReturnValueOnce(valid("n"));
  const { input, insert } = setup([], { recipes: [stub<never>({})] });

  await curateRecipes(input);

  expect(insert.mock.calls[0]?.[0].id).toMatch(/^[0-9a-f-]{36}$/u);
});

it("makes room by dropping the weakest dream recipes first", async () => {
  mocks.checkRecipeDraft.mockReturnValueOnce(valid("n"));
  const crowd = Array.from({ length: 40 }, (_, index) =>
    recipe(`r${index}`, {
      origin: "dream",
      strength: index === 3 ? 0 : 5,
      useCount: 5,
      lastUsedAt: `2026-05-${String(10 + (index % 10)).padStart(2, "0")}T00:00:00Z`,
    }),
  );
  const { input, remove } = setup(crowd, { recipes: [stub<never>({})] });

  const log = await curateRecipes(input);

  expect(remove).toHaveBeenCalledWith("a", ["id-r3"]);
  expect(log[0]).toEqual({
    kind: "recipeDropped",
    text: "r3 (Platz für ein neues)",
  });
});

it("orders equally weak recipes by age", async () => {
  mocks.checkRecipeDraft.mockReturnValueOnce(valid("n"));
  const crowd = Array.from({ length: 40 }, (_, index) =>
    recipe(`r${index}`, {
      origin: "dream",
      lastUsedAt: index === 7 ? "2026-01-01T00:00:00Z" : "2026-05-30T00:00:00Z",
    }),
  );
  const { input, remove } = setup(crowd, { recipes: [stub<never>({})] });

  await curateRecipes(input);

  expect(remove).toHaveBeenCalledWith("a", ["id-r7"]);
});

it("drops rarely used weak dream recipes only", async () => {
  const old = "2026-01-01T00:00:00Z";
  const { input, remove } = setup([
    recipe("rare", {
      origin: "dream",
      strength: 1,
      useCount: 1,
      lastUsedAt: old,
    }),
    recipe("unconfirmed", {
      origin: "dream",
      strength: 1,
      useCount: 0,
      confirmedOn: "2026-01-01",
    }),
    recipe("manual", { strength: 1, useCount: 0, lastUsedAt: old }),
    recipe("strong", { origin: "dream", strength: 2, lastUsedAt: old }),
    recipe("used", {
      origin: "dream",
      strength: 1,
      useCount: 3,
      lastUsedAt: old,
    }),
    recipe("recent", {
      origin: "dream",
      strength: 1,
      useCount: 0,
      lastUsedAt: "2026-05-30T00:00:00Z",
    }),
  ]);

  const log = await curateRecipes(input);

  expect(remove).toHaveBeenCalledTimes(2);
  expect(log.map((line) => line.text)).toEqual([
    "rare (selten genutzt)",
    "unconfirmed (selten genutzt)",
  ]);
});
