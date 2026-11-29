import { expect, it, vi } from "vitest";

import { AgentDreamingAdministration } from "./AgentDreamingAdministration";

import type { Mock } from "vitest";
import type { AgentChatSessionViewer } from "./AgentChatSessionService";
import type { User } from "@/definition/User";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const admin = stub<AgentChatSessionViewer>({
  user: stub<User>({ id: "admin" }),
  isAdministrator: true,
});
const member = stub<AgentChatSessionViewer>({
  user: stub<User>({ id: "member" }),
  isAdministrator: false,
});

const schedule = {
  isEnabled: true,
  interval: 1,
  unit: "days",
  time: null,
  weekday: null,
  isOnFullLogbook: false,
};

function employeeOf(overrides: object = {}): object {
  return {
    dreamSchedule: schedule,
    lastLearningAt: "2026-01-01 10:00:00",
    lastLearningResult: null,
    createdAt: "2025-12-01 00:00:00",
    dreamRequest: null,
    memory: "memory",
    dream: "",
    memoryCharacters: 8000,
    dreamCharacters: 4000,
    connectionId: "c1",
    model: "m1",
    ...overrides,
  };
}

interface Options {
  agent?: object | null;
  employee?: object | null;
  dreaming?: object | null;
  learning?: object | null;
  logbook?: { limit: number } | null;
  count?: number;
  isWorking?: boolean;
  models?: object[];
  dreamTime?: string;
  saved?: boolean;
  withClock?: boolean;
}

interface Doubles {
  readonly service: AgentDreamingAdministration;
  readonly saveSchedule: Mock;
  readonly request: Mock;
  readonly dependencies: { readonly models: Mock };
}

/** Matches any value. */
function anything(): unknown {
  return expect.anything();
}

/** Matches an object that holds at least the given fields. */
function containing(fields: object): unknown {
  return expect.objectContaining(fields);
}

function setup(options: Options = {}): Doubles {
  const saveSchedule = vi.fn(async () => options.saved ?? true);
  const request = vi.fn(async () => "started");
  const learning =
    options.learning === undefined
      ? { request, isRunning: () => false }
      : options.learning;
  const dependencies = {
    store: {
      employees: () => ({
        find: async () =>
          options.employee === undefined ? employeeOf() : options.employee,
      }),
      dreaming: () => ({
        find: async () =>
          options.dreaming === undefined
            ? { model: null, lastRun: null }
            : options.dreaming,
        saveSchedule,
      }),
      sessionSettings: () => ({
        read: async () => ({ dreamTime: options.dreamTime ?? "" }),
      }),
      logbook: () => ({
        settings: async () =>
          options.logbook === undefined ? null : options.logbook,
        count: async () => options.count ?? 0,
      }),
    },
    users: {
      findById: async () =>
        options.agent === undefined
          ? { id: "a1", displayName: "Agent", isAgent: true, isActive: true }
          : options.agent,
    },
    learning,
    isWorkingInChat: () => options.isWorking ?? false,
    models: vi.fn(async () => options.models ?? []),
    ...(options.withClock === false
      ? {}
      : { now: () => new Date("2026-01-05T12:00:00.000Z") }),
  };
  return {
    service: new AgentDreamingAdministration(dependencies as never),
    saveSchedule,
    request,
    dependencies,
  };
}

const storedRun = {
  at: "2026-01-02T00:00:00.000Z",
  status: "changed",
  trigger: "schedule",
  errorCode: null,
  counts: {},
  log: ["line"],
};

it("shows a member the schedule without log and files", async () => {
  const { service } = setup({
    dreaming: { model: null, lastRun: storedRun },
    logbook: { limit: 10 },
    count: 5,
  });

  const overview = await service.overview(member, "a1");

  expect(overview).toMatchObject({
    agentId: "a1",
    agentName: "Agent",
    instanceTime: "03:00",
    models: [],
    ownModelLabel: "m1",
    isRunning: false,
    isWaiting: false,
    files: null,
    canChange: false,
    lastRun: { status: "changed", log: [] },
    memory: { characters: 6, limit: 8000 },
    dream: { characters: 0, limit: 4000, lessons: 0 },
    logbook: { count: 5, fillPercent: 50 },
  });
  expect(overview.nextRunAt).not.toBeNull();
});

it("shows an administrator the log, files and models", async () => {
  const { service, dependencies } = setup({
    dreaming: { model: null, lastRun: storedRun },
    logbook: { limit: 2 },
    count: 5,
    dreamTime: "04:30",
    isWorking: true,
    models: [
      { connectionId: undefined, model: "x", name: "No connection" },
      { connectionId: "c1", model: "m1", name: "Own model" },
    ],
    employee: employeeOf({ dreamRequest: "now" }),
  });

  const overview = await service.overview(admin, "a1");

  expect(dependencies.models).toHaveBeenCalledWith("admin");
  expect(overview).toMatchObject({
    instanceTime: "04:30",
    ownModelLabel: "Own model",
    models: [{ connectionId: "c1", model: "m1", label: "Own model" }],
    isWaiting: true,
    files: { memory: "memory", dream: "" },
    canChange: true,
    lastRun: { log: ["line"] },
    logbook: { count: 5, fillPercent: 100 },
  });
});

it("names a running dream and no next run while it is off", async () => {
  const { service } = setup({
    learning: { request: vi.fn(), isRunning: () => true },
    isWorking: true,
    employee: employeeOf({
      dreamRequest: "now",
      dreamSchedule: { ...schedule, isEnabled: false },
    }),
  });

  expect(await service.overview(member, "a1")).toMatchObject({
    isRunning: true,
    isWaiting: false,
    nextRunAt: null,
  });
});

it("works without a dream service and the real clock", async () => {
  const { service } = setup({ learning: null, withClock: false });

  expect(await service.overview(member, "a1")).toMatchObject({
    isRunning: false,
    isWaiting: false,
  });
});

it("rebuilds the last run of a migrated agent", async () => {
  const stored = {
    status: "ok",
    errorCode: null,
    added: 1,
    merged: 2,
    removed: 3,
  };
  const { service } = setup({
    employee: employeeOf({ lastLearningResult: stored }),
  });

  expect((await service.overview(admin, "a1")).lastRun).toEqual({
    at: "2026-01-01T10:00:00Z",
    status: "ok",
    trigger: null,
    errorCode: null,
    counts: containing({
      lessonLearned: 1,
      lessonStrengthened: 2,
      lessonDropped: 3,
    }),
    log: [],
  });
});

it("shows no last run without a result or a time", async () => {
  const stored = {
    status: "ok",
    errorCode: null,
    added: 1,
    merged: 2,
    removed: 3,
  };

  expect((await setup().service.overview(admin, "a1")).lastRun).toBeNull();
  expect(
    (
      await setup({
        employee: employeeOf({
          lastLearningResult: stored,
          lastLearningAt: null,
        }),
      }).service.overview(admin, "a1")
    ).lastRun,
  ).toBeNull();
});

it("refuses an overview of a missing agent or record", async () => {
  for (const options of [
    { agent: null },
    { agent: { isAgent: false } },
    { employee: null },
    { dreaming: null },
  ])
    await expect(
      setup(options).service.overview(admin, "a1"),
    ).rejects.toMatchObject({ code: "notFound" });
});

const form = {
  enabled: "true",
  interval: "7",
  unit: "days",
  time: "05:00",
  weekday: "2",
  onFullLogbook: false,
  modelConnectionId: "",
  model: "",
};

it("saves a weekly schedule", async () => {
  const { service, saveSchedule } = setup();

  await service.saveSettings(admin, "a1", form);

  expect(saveSchedule).toHaveBeenCalledWith("a1", {
    schedule: {
      isEnabled: true,
      interval: 7,
      unit: "days",
      time: "05:00",
      weekday: 2,
      isOnFullLogbook: false,
    },
    model: null,
  });
});

it("drops time and weekday where they do not apply", async () => {
  const { service, saveSchedule } = setup();

  await service.saveSettings(admin, "a1", {
    ...form,
    enabled: false,
    unit: "hours",
    interval: 6,
    time: "",
    weekday: "",
    onFullLogbook: "true",
  });
  await service.saveSettings(admin, "a1", { ...form, interval: 3 });

  expect(saveSchedule).toHaveBeenNthCalledWith(1, "a1", {
    schedule: {
      isEnabled: false,
      interval: 6,
      unit: "hours",
      time: null,
      weekday: null,
      isOnFullLogbook: true,
    },
    model: null,
  });
  expect(saveSchedule).toHaveBeenNthCalledWith(2, "a1", {
    schedule: containing({ interval: 3, weekday: null }),
    model: null,
  });
});

it("saves a model the administrator may choose", async () => {
  const { service, saveSchedule } = setup({
    models: [
      { connectionId: "c9", model: "m1" },
      { connectionId: "c1", model: "m1" },
    ],
  });

  await service.saveSettings(admin, "a1", {
    ...form,
    modelConnectionId: "c1",
    model: "m1",
  });

  expect(saveSchedule).toHaveBeenCalledWith("a1", {
    schedule: anything(),
    model: { connectionId: "c1", model: "m1" },
  });
});

it("refuses a model the administrator may not choose", async () => {
  const { service } = setup({
    models: [{ connectionId: "c1", model: "other" }],
  });

  await expect(
    service.saveSettings(admin, "a1", {
      ...form,
      modelConnectionId: "c1",
      model: "m1",
    }),
  ).rejects.toMatchObject({ code: "invalidInput" });
});

it("refuses invalid settings", async () => {
  const { service } = setup();

  await expect(service.saveSettings(member, "a1", form)).rejects.toMatchObject({
    code: "forbidden",
  });
  for (const input of [
    {},
    { ...form, modelConnectionId: "c1" },
    { ...form, interval: 0 },
    { ...form, unit: "days", interval: 7, weekday: 9 },
  ])
    await expect(
      service.saveSettings(admin, "a1", input),
    ).rejects.toMatchObject({
      code: "invalidInput",
    });
  await expect(
    setup({ agent: null }).service.saveSettings(admin, "a1", form),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(
    setup({ saved: false }).service.saveSettings(admin, "a1", form),
  ).rejects.toMatchObject({ code: "notFound" });
});

it("starts a dream run", async () => {
  const { service, request } = setup();

  expect(await service.runNow(admin, "a1")).toBe("started");
  expect(request).toHaveBeenCalledWith("a1", "manual");
});

it("refuses to start a dream run", async () => {
  await expect(setup().service.runNow(member, "a1")).rejects.toMatchObject({
    code: "forbidden",
  });
  await expect(
    setup({ agent: { isAgent: true, isActive: false } }).service.runNow(
      admin,
      "a1",
    ),
  ).rejects.toMatchObject({ code: "inactive" });
  await expect(
    setup({ learning: null }).service.runNow(admin, "a1"),
  ).rejects.toMatchObject({ code: "unavailable" });
});
