import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import { AgentLessonsAdministration } from "./AgentLessonsAdministration";
import { lessonId, renderDreamDocument } from "./AgentDreamDocument";
import type { AgentChatSessionViewer } from "./AgentChatSessionService";

/** A partial double of a collaborator, typed as the collaborator. */
function double<T>(partial: object): T {
  return partial as T;
}

const admin = double<AgentChatSessionViewer>({ isAdministrator: true });
const reader = double<AgentChatSessionViewer>({ isAdministrator: false });
const lesson = {
  text: "Always check",
  evidence: "chat",
  date: "2026-01-01",
  strength: 2,
  isActive: true,
};
const dream = renderDreamDocument([lesson, { ...lesson, text: "Second one" }]);
const id = lessonId(lesson.text);

function recipe(overrides: object = {}): object {
  return {
    id: "r1",
    name: "guide",
    kind: "knowledge",
    summary: "s",
    keywords: [],
    parameters: [],
    steps: [],
    body: "b",
    evidence: "e",
    confirmedOn: "2026-01-02",
    strength: 3,
    useCount: 1,
    lastUsedAt: null,
    isActive: true,
    disabledReason: null,
    failureStreak: 0,
    lastError: null,
    origin: "dream",
    ...overrides,
  };
}

function setup(
  options: {
    agent?: object | null;
    employee?: object | null;
    now?: boolean;
  } = {},
): {
  service: AgentLessonsAdministration;
  recipes: Record<string, ReturnType<typeof vi.fn>>;
  saveDream: ReturnType<typeof vi.fn>;
} {
  const recipes = {
    list: vi.fn(async () => [recipe()]),
    findById: vi.fn(async () => recipe()),
    findByName: vi.fn(async () => null),
    update: vi.fn(async () => undefined),
    setActive: vi.fn(async () => true),
    remove: vi.fn(async () => 1),
  };
  const saveDream = vi.fn(async () => undefined);
  const service = new AgentLessonsAdministration({
    store: double({
      employees: () => ({
        find: async () =>
          options.employee === undefined
            ? { dream, dreamCharacters: 1_000 }
            : options.employee,
      }),
      recipes: () => recipes,
    }),
    users: double({
      findById: async () =>
        options.agent === undefined
          ? { id: "a", displayName: "Agent", isAgent: true }
          : options.agent,
    }),
    memory: double({ saveDream }),
    ...(options.now === false
      ? {}
      : { now: () => new Date("2026-02-03T10:00:00Z") }),
  });
  return { service, recipes, saveDream };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "none";
  } catch (error) {
    return error instanceof AgentEmployeeError ? error.code : "other";
  }
}

it("reads lessons and recipes for an administrator", async () => {
  const overview = await setup().service.overview(admin, "a");

  expect(overview.lessons).toContainEqual(
    expect.objectContaining({
      id,
      text: lesson.text,
      evidence: "chat",
      strength: 2,
      isActive: true,
    }),
  );
  expect(overview).toMatchObject({
    agentId: "a",
    agentName: "Agent",
    canChange: true,
    dream: { limit: 1_000 },
    recipes: [{ id: "r1", name: "guide", date: "2026-01-02", origin: "dream" }],
  });
});

it("reads the lessons with the system clock", async () => {
  const overview = await setup({ now: false }).service.overview(admin, "a");

  expect(overview.lessons).toHaveLength(2);
});

it("reads nothing for a viewer who is no administrator", async () => {
  const overview = await setup({ now: false }).service.overview(reader, "a");

  expect(overview).toMatchObject({
    lessons: [],
    recipes: [],
    canChange: false,
  });
});

it("hides an overview of no agent or no employee", async () => {
  expect(await code(setup({ agent: null }).service.overview(admin, "a"))).toBe(
    "notFound",
  );
  expect(
    await code(
      setup({ agent: { isAgent: false } }).service.overview(admin, "a"),
    ),
  ).toBe("notFound");
  expect(
    await code(setup({ employee: null }).service.overview(admin, "a")),
  ).toBe("notFound");
});

it("saves an edited lesson", async () => {
  const { service, saveDream } = setup();

  await service.saveLesson(admin, "a", {
    lessonId: id,
    text: " New ",
    evidence: "ev",
  });

  expect(saveDream).toHaveBeenCalledWith("a", expect.stringContaining("- New"));
});

it("refuses a lesson that is invalid, foreign or gone", async () => {
  const { service } = setup();

  expect(await code(service.saveLesson(reader, "a", {}))).toBe("forbidden");
  expect(await code(service.saveLesson(admin, "a", { lessonId: id }))).toBe(
    "invalidInput",
  );
  expect(
    await code(
      service.saveLesson(admin, "a", {
        lessonId: "x",
        text: "t",
        evidence: "e",
      }),
    ),
  ).toBe("notFound");
  expect(
    await code(
      setup({ employee: null }).service.saveLesson(admin, "a", {
        lessonId: id,
        text: "t",
        evidence: "e",
      }),
    ),
  ).toBe("notFound");
});

it("switches a lesson off and removes it", async () => {
  const { service, saveDream } = setup();

  await service.setLessonActive(admin, "a", { id, isActive: false });
  expect(saveDream).toHaveBeenLastCalledWith(
    "a",
    expect.stringContaining("aus"),
  );

  await service.removeLesson(admin, "a", id);
  expect(saveDream).toHaveBeenLastCalledWith(
    "a",
    expect.not.stringContaining("Always"),
  );

  expect(await code(service.removeLesson(admin, "a", "x"))).toBe("notFound");
  expect(
    await code(service.setLessonActive(reader, "a", { id, isActive: true })),
  ).toBe("forbidden");
  expect(
    await code(
      service.setLessonActive(admin, "a", { id: "x", isActive: true }),
    ),
  ).toBe("notFound");
});

it("refuses a lesson change for an account that is no agent", async () => {
  expect(
    await code(setup({ agent: null }).service.removeLesson(admin, "a", id)),
  ).toBe("notFound");
});

const recipeForm = {
  recipeId: "r1",
  name: "Guide Two",
  summary: "sum",
  body: "text",
};

it("saves a recipe", async () => {
  const { service, recipes } = setup();

  await service.saveRecipe(admin, "a", { ...recipeForm, keywords: "A, b" });

  expect(recipes.update).toHaveBeenCalledWith(
    "a",
    "r1",
    expect.objectContaining({ name: "guide-two", keywords: ["a", "b"] }),
    { reactivate: false },
  );
});

it("saves a recipe whose name another recipe does not hold", async () => {
  const { service, recipes } = setup();
  recipes.findByName.mockResolvedValue(recipe());

  await service.saveRecipe(admin, "a", recipeForm);

  expect(recipes.update).toHaveBeenCalledTimes(1);
});

it("accepts JSON text for parameters and steps", async () => {
  const { service, recipes } = setup();
  recipes.findById.mockResolvedValue(recipe({ kind: "flow" }));

  await service.saveRecipe(admin, "a", {
    ...recipeForm,
    parameters: JSON.stringify([{ name: "who" }]),
    steps: [{ tool: "tool", input: { a: "{{who}}" } }],
  });
  const refused = service.saveRecipe(admin, "a", {
    ...recipeForm,
    steps: "{broken",
  });

  expect(recipes.update).toHaveBeenCalledTimes(1);
  expect(await code(refused)).toBe("invalidInput");
});

it("rethrows an unexpected parse failure", async () => {
  const { service } = setup();
  const failure = new TypeError("odd");
  const parse = vi.spyOn(JSON, "parse").mockImplementation(() => {
    throw failure;
  });

  try {
    await expect(
      service.saveRecipe(admin, "a", { ...recipeForm, steps: "[]" }),
    ).rejects.toBe(failure);
  } finally {
    parse.mockRestore();
  }
});

it("refuses a recipe that is invalid, gone or in conflict", async () => {
  const { service, recipes } = setup();

  expect(await code(service.saveRecipe(reader, "a", recipeForm))).toBe(
    "forbidden",
  );
  expect(await code(service.saveRecipe(admin, "a", {}))).toBe("invalidInput");
  expect(
    await code(service.saveRecipe(admin, "a", { ...recipeForm, summary: " " })),
  ).toBe("invalidInput");
  recipes.findByName.mockResolvedValue(recipe({ id: "other" }));
  expect(await code(service.saveRecipe(admin, "a", recipeForm))).toBe(
    "conflict",
  );
  recipes.findById.mockResolvedValue(null);
  expect(await code(service.saveRecipe(admin, "a", recipeForm))).toBe(
    "notFound",
  );
});

it("switches a recipe on or off", async () => {
  const { service, recipes } = setup();

  await service.setRecipeActive(admin, "a", { id: "r1", isActive: false });
  expect(recipes.setActive).toHaveBeenCalledWith("a", "r1", false);

  expect(
    await code(service.setRecipeActive(admin, "a", { id: "", isActive: true })),
  ).toBe("invalidInput");
  recipes.setActive.mockResolvedValue(false);
  expect(
    await code(
      service.setRecipeActive(admin, "a", { id: "r1", isActive: true }),
    ),
  ).toBe("notFound");
});

it("deletes a recipe", async () => {
  const { service, recipes } = setup();

  await service.removeRecipe(admin, "a", "r1");
  expect(recipes.remove).toHaveBeenCalledWith("a", ["r1"]);

  recipes.remove.mockResolvedValue(0);
  expect(await code(service.removeRecipe(admin, "a", "r1"))).toBe("notFound");
  expect(await code(service.removeRecipe(admin, "a", ""))).toBe("invalidInput");
});
