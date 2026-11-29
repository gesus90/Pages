import { beforeEach, expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import { AgentLearningService } from "./AgentLearningService";

import type { StoredAgentEmployee } from "@/backend/database/repositories/employee/AgentEmployeeRepository";
import type { AgentLearningDependencies } from "./AgentLearningService";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  event: vi.fn(),
  digest: vi.fn(),
  merge: vi.fn(),
  parseDream: vi.fn(),
  renderDream: vi.fn(),
  takeIntoMemory: vi.fn(),
  curate: vi.fn(),
  isDue: vi.fn(),
  iso: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logged,
  logEvent: mocks.event,
}));
vi.mock(
  "@/backend/database/repositories/employee/AgentToolUseRepository",
  () => ({ TOOL_USE_RETENTION_DAYS: 2 }),
);
vi.mock("./AgentDreamEvidence", () => ({ digestToolUses: mocks.digest }));
vi.mock("./AgentDreamDocument", () => ({
  mergeDreamLessons: mocks.merge,
  parseDreamDocument: mocks.parseDream,
  renderDreamDocument: mocks.renderDream,
}));
vi.mock("./AgentDreamMemory", () => ({ takeIntoMemory: mocks.takeIntoMemory }));
vi.mock("./AgentDreamRecipes", () => ({ curateRecipes: mocks.curate }));
vi.mock("./AgentDreamSchedule", () => ({ isDreamDue: mocks.isDue }));
vi.mock("./AgentLogbookInput", () => ({
  logbookKindName: (kind: string) => `kind:${kind}`,
}));
vi.mock("./AgentLogbookService", () => ({ logbookChatLabel: () => "label" }));
vi.mock("./AgentEmployeeText", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  databaseTimeToIso: mocks.iso,
}));

const NOW = new Date("2026-05-05T12:00:00.000Z");

const employee = {
  userId: "a1",
  learnedThrough: null,
  dream: "dream text",
  memory: "## T\n- Quelle: –",
  dreamCharacters: 1000,
} as unknown as StoredAgentEmployee;

interface Overrides {
  agent?: unknown;
  employee?: unknown;
  dreaming?: unknown;
  sources?: unknown[];
  logbook?: unknown[];
  uses?: unknown[];
  recipes?: unknown[];
  answer?: unknown;
  busy?: boolean;
  noClock?: boolean;
  createId?: () => string;
  settings?: () => Promise<{ dreamTime: string }>;
}

function setup(overrides: Overrides = {}): {
  service: AgentLearningService;
  saveRequest: ReturnType<typeof vi.fn>;
  saveLearning: ReturnType<typeof vi.fn>;
  saveRun: ReturnType<typeof vi.fn>;
  saveDream: ReturnType<typeof vi.fn>;
  dream: ReturnType<typeof vi.fn>;
  prune: ReturnType<typeof vi.fn>;
  recordLearning: ReturnType<typeof vi.fn>;
} {
  const saveRequest = vi.fn().mockResolvedValue(undefined);
  const saveLearning = vi.fn().mockResolvedValue(undefined);
  const saveRun = vi.fn().mockResolvedValue(undefined);
  const saveDream = vi.fn().mockResolvedValue(undefined);
  const prune = vi.fn().mockResolvedValue(undefined);
  const recordLearning = vi.fn().mockResolvedValue(undefined);
  const dream = vi
    .fn()
    .mockResolvedValue(
      overrides.answer === undefined ? { lessons: [] } : overrides.answer,
    );
  const has = (key: keyof Overrides): boolean => key in overrides;
  const dependencies = {
    store: {
      employees: () => ({
        find: async () => (has("employee") ? overrides.employee : employee),
        saveLearning,
      }),
      dreaming: () => ({
        find: async () =>
          has("dreaming")
            ? overrides.dreaming
            : { logbookThrough: 0, toolsThrough: 0, model: null },
        saveRequest,
        saveRun,
      }),
      sources: () => ({ read: async () => overrides.sources ?? [] }),
      logbook: () => ({ forDreaming: async () => overrides.logbook ?? [] }),
      toolUses: () => ({ since: async () => overrides.uses ?? [], prune }),
      recipes: () => ({ list: async () => overrides.recipes ?? [] }),
      sessionSettings: () => ({
        read: overrides.settings ?? (async () => ({ dreamTime: "04:00" })),
      }),
    },
    users: {
      findById: async () =>
        has("agent")
          ? overrides.agent
          : { id: "a1", isAgent: true, isActive: true },
    },
    memory: { saveDream },
    model: { dream },
    activity: { recordLearning },
    ...(overrides.noClock ? {} : { now: () => NOW }),
    ...(overrides.busy === undefined
      ? {}
      : { isWorkingInChat: () => overrides.busy }),
    ...(overrides.createId ? { createId: overrides.createId } : {}),
  } as unknown as AgentLearningDependencies;
  return {
    service: new AgentLearningService(dependencies),
    saveRequest,
    saveLearning,
    saveRun,
    saveDream,
    dream,
    prune,
    recordLearning,
  };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.digest.mockReturnValue("digest");
  mocks.parseDream.mockReturnValue({ parsed: true });
  mocks.merge.mockReturnValue({
    lessons: ["l"],
    addedTexts: ["a"],
    mergedTexts: ["m"],
    removedTexts: ["r"],
  });
  mocks.renderDream.mockReturnValue("new dream");
  mocks.takeIntoMemory.mockResolvedValue({
    log: [{ kind: "memoryTaken", text: "t" }],
    archived: 2,
  });
  mocks.curate.mockResolvedValue([{ kind: "recipeCreated", text: "r" }]);
  mocks.isDue.mockReturnValue(true);
  mocks.iso.mockImplementation((time: string) => `${time.replace(" ", "T")}Z`);
});

const logbookEntry = {
  kind: "k",
  text: "x",
  source: {},
  createdAt: "c",
  sequence: 7,
};
const failedRecipe = {
  name: "n",
  kind: "flow",
  summary: "s",
  strength: 1,
  useCount: 2,
  steps: [{ tool: "t" }],
  isActive: true,
  disabledReason: "failed",
  lastError: null,
};

it("tells whether a run is due and uses the default time when settings fail", async () => {
  const doubles = setup();
  expect(await doubles.service.isDue(employee)).toBe(true);
  expect(mocks.isDue).toHaveBeenCalledWith(employee, NOW, "04:00");

  const failing = setup({ settings: () => Promise.reject(new Error("db")) });
  await failing.service.isDue(employee);
  expect(mocks.isDue).toHaveBeenLastCalledWith(employee, NOW, "03:00");
  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

it("ends unchanged without anything new", async () => {
  const doubles = setup();

  const result = await doubles.service.run("a1");

  expect(result).toMatchObject({ status: "unchanged" });
  expect(doubles.dream).not.toHaveBeenCalled();
  expect(doubles.saveRun.mock.calls[0]?.[1]).toMatchObject({
    run: { trigger: "schedule", at: "2026-05-05T12:00:00Z" },
  });
  expect(doubles.recordLearning).toHaveBeenCalled();
});

it("falls back to the database time if it has no ISO form", async () => {
  mocks.iso.mockReturnValue(null);
  const doubles = setup();

  await doubles.service.run("a1");

  expect(doubles.saveRun.mock.calls[0]?.[1]).toMatchObject({
    run: { at: "2026-05-05 12:00:00" },
  });
});

it("does not run for missing or inactive agents", async () => {
  expect(await setup({ agent: null }).service.run("a1")).toBeNull();
  expect(
    await setup({ agent: { isAgent: false, isActive: true } }).service.run(
      "a1",
    ),
  ).toBeNull();
  expect(
    await setup({ agent: { isAgent: true, isActive: false } }).service.run(
      "a1",
    ),
  ).toBeNull();
  expect(await setup({ employee: null }).service.run("a1")).toBeNull();
  expect(await setup({ dreaming: null }).service.run("a1")).toBeNull();
});

it("does not run twice at once", async () => {
  const doubles = setup({ logbook: [logbookEntry] });
  const first = doubles.service.run("a1");

  expect(doubles.service.isRunning("a1")).toBe(true);
  expect(await doubles.service.run("a1")).toBeNull();
  await first;
  expect(doubles.service.isRunning("a1")).toBe(false);
});

it("waits while the agent works in a chat", async () => {
  const doubles = setup({ busy: true });

  expect(await doubles.service.run("a1", { trigger: "manual" })).toBeNull();
  expect(doubles.saveRequest).toHaveBeenCalledWith("a1", {
    at: "2026-05-05 12:00:00",
    trigger: "manual",
  });
  expect(await doubles.service.run("a1")).toBeNull();
  expect(doubles.saveRequest).toHaveBeenCalledTimes(1);
  expect(await doubles.service.request("a1", "manual")).toBe("waiting");
  expect(doubles.saveRequest).toHaveBeenCalledTimes(2);
});

it("starts a requested run in the background and logs its failure", async () => {
  const quiet = setup({ busy: false });
  expect(await quiet.service.request("a1", "manual")).toBe("started");
  await vi.waitFor(() => expect(quiet.saveRun).toHaveBeenCalled());

  const free = setup({ employee: undefined });
  expect(await free.service.request("a1", "manual")).toBe("started");

  const failing = setup();
  failing.saveRun.mockRejectedValue(new Error("db"));
  await failing.service.request("a1", "manual");
  await vi.waitFor(() => expect(mocks.logged).toHaveBeenCalled());
});

it("applies the answer of the model", async () => {
  const doubles = setup({
    sources: [{ at: "s-at" }],
    logbook: [logbookEntry],
    uses: [{ id: 9 }],
    recipes: [
      failedRecipe,
      {
        ...failedRecipe,
        isActive: false,
        disabledReason: null,
        lastError: "e",
      },
    ],
    dreaming: { logbookThrough: 1, toolsThrough: 2, model: "big" },
    answer: { lessons: [{ text: "lesson" }] },
    createId: () => "id",
  });

  const result = await doubles.service.run("a1", { trigger: "manual" });

  expect(result).toEqual({
    status: "updated",
    added: 1,
    merged: 1,
    archived: 2,
    removed: 1,
    errorCode: null,
  });
  const input = doubles.dream.mock.calls[0];
  expect(input?.[0]).toMatchObject({ model: "big" });
  expect(input?.[1]).toMatchObject({
    dream: "dream text",
    topics: [{ title: "T" }],
    toolUse: "digest",
    logbook: [{ kind: "kind:k", chat: "label", at: "c" }],
    recipes: [
      { disabled: null, tools: ["t"] },
      { disabled: { reason: "manual", error: "e" } },
    ],
  });
  expect(doubles.saveDream).toHaveBeenCalledWith("a1", "new dream");
  expect(mocks.curate.mock.calls[0]?.[0]).toHaveProperty("createId");
  expect(doubles.prune).toHaveBeenCalledWith("a1", "2026-05-03 12:00:00");
  expect(doubles.saveLearning).toHaveBeenCalledWith(
    "a1",
    expect.objectContaining({ learnedThrough: "s-at" }),
  );
  expect(doubles.saveRun.mock.calls[0]?.[1]).toMatchObject({
    logbookThrough: 7,
    toolsThrough: 9,
  });
});

it("keeps the dream and reports unchanged when nothing changed", async () => {
  mocks.renderDream.mockReturnValue("dream text");
  mocks.takeIntoMemory.mockResolvedValue({ log: [], archived: 0 });
  mocks.curate.mockResolvedValue([]);
  mocks.merge.mockReturnValue({
    lessons: [],
    addedTexts: [],
    mergedTexts: [],
    removedTexts: [],
  });
  const doubles = setup({
    uses: [{ id: 1 }],
    answer: { lessons: [{ text: "x" }] },
  });

  const result = await doubles.service.run("a1");

  expect(result).toMatchObject({ status: "unchanged" });
  expect(doubles.saveDream).not.toHaveBeenCalled();
  expect(mocks.curate.mock.calls[0]?.[0]).not.toHaveProperty("createId");
});

it("fails for an unreadable answer", async () => {
  const doubles = setup({ uses: [{ id: 1 }], answer: null });

  expect(await doubles.service.run("a1")).toMatchObject({
    status: "failed",
    errorCode: "invalidAnswer",
  });
});

it("handles errors of a run", async () => {
  const busy = setup({ uses: [{ id: 1 }] });
  busy.dream.mockRejectedValue(new AgentEmployeeError("busy"));
  expect(await busy.service.run("a1")).toBeNull();

  const known = setup({ uses: [{ id: 1 }] });
  known.dream.mockRejectedValue(new AgentEmployeeError("forbidden"));
  expect(await known.service.run("a1")).toMatchObject({
    status: "failed",
    errorCode: "forbidden",
  });

  const unknown = setup({ uses: [{ id: 1 }] });
  unknown.dream.mockRejectedValue(new Error("boom"));
  expect(await unknown.service.run("a1")).toMatchObject({
    status: "failed",
    errorCode: "failed",
  });
  expect(mocks.logged).toHaveBeenCalledTimes(1);
});

it("counts a failed recipe as news and ignores other recipes", async () => {
  const failed = setup({ recipes: [failedRecipe] });
  const fine = setup({ recipes: [{ ...failedRecipe, disabledReason: null }] });

  await failed.service.run("a1");
  await fine.service.run("a1");

  expect(failed.dream).toHaveBeenCalledTimes(1);
  expect(fine.dream).not.toHaveBeenCalled();
});

it("reads the system clock without an injected one", async () => {
  await setup({ noClock: true }).service.isDue(employee);

  expect(mocks.isDue.mock.calls[0]?.[1]).toBeInstanceOf(Date);
});
