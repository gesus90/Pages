import { beforeEach, expect, it, vi } from "vitest";

import { AgentChatTaskError } from "@/backend/error/AgentChatTaskError";
import { AutomationError } from "@/backend/error/AutomationError";

import { AgentChatTaskService } from "./AgentChatTaskService";
import { AgentChatTaskScheduleError } from "./AgentChatTaskSchedule";

import type * as Schedule from "./AgentChatTaskSchedule";
import type { AgentChatTaskDependencies } from "./AgentChatTaskService";
import type { AgentChatTaskRequest } from "@/definition/AgentChatTask";
import type { User } from "@/definition/User";

/** A partial double of a collaborator, typed as the collaborator. */
function double<T>(partial: object): T {
  return partial as T;
}

const mocks = vi.hoisted(() => ({
  trigger: vi.fn(),
  describe: vi.fn(),
}));

vi.mock("./AgentChatTaskPrompt", () => ({
  chatTaskName: (request: string) => `name:${request}`,
  chatTaskPrompt: (input: { request: string }) => `prompt:${input.request}`,
}));
vi.mock("./AgentChatTaskSchedule", async (importOriginal) => ({
  ...(await importOriginal<typeof Schedule>()),
  chatTaskTrigger: mocks.trigger,
  describeChatTaskTrigger: mocks.describe,
}));

const now = new Date("2026-03-01T12:00:00.000Z");
const account = {
  isActive: true,
  timeZone: "UTC",
  language: "en",
  displayName: "Anna",
};

beforeEach(() => {
  mocks.trigger.mockReset().mockReturnValue({ type: "once" });
  mocks.describe.mockReset().mockReturnValue("when");
});

type Stored = Record<string, unknown>;

function person(id: string, overrides: object = {}): User {
  return {
    id,
    displayName: `N-${id}`,
    isActive: true,
    ...overrides,
  } as unknown as User;
}

function task(overrides: Stored = {}): Stored {
  return {
    automationId: "t1",
    agentId: "ag",
    requesterId: "p",
    chat: { kind: "direct", personId: "p" },
    kind: "reminder",
    request: "req",
    instruction: "ins",
    createdAt: "c",
    ...overrides,
  };
}

interface Setup {
  service: AgentChatTaskService;
  fakes: {
    create: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    setActive: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    find: ReturnType<typeof vi.fn>;
    insert: ReturnType<typeof vi.fn>;
    taskFind: ReturnType<typeof vi.fn>;
    listForChat: ReturnType<typeof vi.fn>;
    countForChat: ReturnType<typeof vi.fn>;
    updateTexts: ReturnType<typeof vi.fn>;
    account: ReturnType<typeof vi.fn>;
    members: ReturnType<typeof vi.fn>;
    findById: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
  };
}

function setup(withClock = true): Setup {
  const users = new Map<string, User>([
    ["p", person("p")],
    ["ag", person("ag", { isAgent: true })],
  ]);
  const fakes = {
    create: vi.fn(async () => ({ id: "t1" })),
    update: vi.fn(async () => undefined),
    setActive: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    find: vi.fn(async () => ({
      revision: 4,
      trigger: { type: "once" },
      isActive: true,
      nextRunAt: "next",
    })),
    insert: vi.fn(async () => undefined),
    taskFind: vi.fn(async () => task()),
    listForChat: vi.fn(async () => [task()]),
    countForChat: vi.fn(async () => 0),
    updateTexts: vi.fn(async () => undefined),
    account: vi.fn(async () => account),
    members: vi.fn(async () => ["p", "ag"]),
    findById: vi.fn(async (id: string) => users.get(id) ?? null),
    limit: vi.fn(async () => 5),
  };
  const dependencies: AgentChatTaskDependencies = {
    automations: double({
      create: fakes.create,
      update: fakes.update,
      setActive: fakes.setActive,
      delete: fakes.delete,
    }),
    account: fakes.account as never,
    stored: double({ find: fakes.find }),
    tasks: double({
      insert: fakes.insert,
      find: fakes.taskFind,
      listForChat: fakes.listForChat,
      countForChat: fakes.countForChat,
      updateTexts: fakes.updateTexts,
    }),
    users: double({ findById: fakes.findById }),
    members: fakes.members,
    limit: fakes.limit,
    ...(withClock ? { now: () => now } : {}),
  };
  return { service: new AgentChatTaskService(dependencies), fakes };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "none";
  } catch (error) {
    return error instanceof AgentChatTaskError
      ? error.code
      : `other:${String(error)}`;
  }
}

const direct = { kind: "direct", personId: "p" } as const;
const group = {
  kind: "conversation",
  conversationId: "g",
  askerId: "p",
} as const;
const request = double<AgentChatTaskRequest>({
  kind: "reminder",
  request: "R",
  instruction: "I",
  schedule: {},
});

it("creates a task in a direct chat", async () => {
  const { service, fakes } = setup();

  const receipt = await service.bind("ag", direct).create(request);

  expect(receipt).toMatchObject({
    when: "when",
    task: { id: "t1", agentName: "N-ag" },
  });
  expect(fakes.create).toHaveBeenCalledWith(
    "p",
    expect.objectContaining({ name: "name:R", deleteAfterSuccess: true }),
  );
  expect(fakes.insert).toHaveBeenCalledWith(
    expect.objectContaining({
      createdAt: now.toISOString(),
      chat: { kind: "direct", personId: "p" },
    }),
  );
});

it("creates a recurring task in a group", async () => {
  mocks.trigger.mockReturnValue({ type: "interval" });
  const { service, fakes } = setup();

  await service.bind("ag", group).create(request);

  expect(fakes.insert).toHaveBeenCalledWith(
    expect.objectContaining({ chat: { kind: "group", conversationId: "g" } }),
  );
  expect(fakes.create).toHaveBeenCalledWith(
    "p",
    expect.objectContaining({ deleteAfterSuccess: false }),
  );
});

it("uses the system clock without a given one", async () => {
  const { service } = setup(false);

  expect(await service.bind("ag", direct).create(request)).toMatchObject({
    when: "when",
  });
});

it("refuses a requester that may not plan", async () => {
  const { service, fakes } = setup();

  expect(
    await code(service.bind("ag", { ...group, askerId: null }).create(request)),
  ).toBe("forbidden");
  fakes.findById.mockResolvedValueOnce(null);
  expect(await code(service.bind("ag", direct).create(request))).toBe(
    "forbidden",
  );
  fakes.findById.mockResolvedValueOnce(person("p", { isAgent: true }));
  expect(await code(service.bind("ag", direct).create(request))).toBe(
    "forbidden",
  );
  fakes.findById.mockResolvedValueOnce(person("p", { isActive: false }));
  expect(await code(service.bind("ag", direct).create(request))).toBe(
    "forbidden",
  );
  fakes.members.mockResolvedValueOnce(["ag"]);
  expect(await code(service.bind("ag", group).create(request))).toBe(
    "forbidden",
  );
  fakes.members.mockResolvedValueOnce(["p"]);
  expect(await code(service.bind("ag", group).create(request))).toBe(
    "forbidden",
  );
});

it("refuses a task over the limit or without an account", async () => {
  const { service, fakes } = setup();
  fakes.countForChat.mockResolvedValueOnce(5);
  expect(await code(service.bind("ag", direct).create(request))).toBe(
    "limit_reached",
  );

  fakes.account.mockResolvedValueOnce(null);
  expect(await code(service.bind("ag", direct).create(request))).toBe(
    "forbidden",
  );
  fakes.account.mockResolvedValueOnce({ ...account, isActive: false });
  expect(await code(service.bind("ag", direct).create(request))).toBe(
    "forbidden",
  );
});

it("translates refusals of the schedule and the automations", async () => {
  const { service, fakes } = setup();
  const create = (): Promise<unknown> =>
    service.bind("ag", direct).create(request);

  mocks.trigger.mockImplementationOnce(() => {
    throw new AgentChatTaskScheduleError("time_in_past");
  });
  expect(await code(create())).toBe("time_in_past");

  const cases: [AutomationError, string][] = [
    [new AutomationError("forbidden"), "forbidden"],
    [new AutomationError("not_found"), "not_found"],
    [
      new AutomationError("conflict", { reason: "time_required" }),
      "time_in_past",
    ],
    [new AutomationError("conflict", { reason: "run_active" }), "run_active"],
    [new AutomationError("conflict", { reason: "validation" }), "invalid"],
  ];
  for (const [error, expected] of cases) {
    fakes.create.mockRejectedValueOnce(error);
    expect(await code(create())).toBe(expected);
  }

  fakes.create.mockRejectedValueOnce(new Error("raw"));
  expect(await code(create())).toBe("other:Error: raw");
});

it("fails when the stored task has no automation", async () => {
  const { service, fakes } = setup();
  fakes.find.mockResolvedValue(null);

  expect(await code(service.bind("ag", direct).create(request))).toBe(
    "not_found",
  );
});

it("lists the tasks of the job", async () => {
  const { service } = setup();

  const receipts = await service.bind("ag", direct).list();

  expect(receipts).toHaveLength(1);
  expect(receipts[0]?.task.requesterName).toBe("N-p");
});

it("falls back to German when the account is gone", async () => {
  const { service, fakes } = setup();
  fakes.account.mockResolvedValue(null);

  await service.bind("ag", direct).list();

  expect(mocks.describe).toHaveBeenCalledWith(expect.anything(), {
    now,
    language: "de",
  });
});

it("hides a task whose automation is gone", async () => {
  const { service, fakes } = setup();
  fakes.find.mockResolvedValue(null);

  expect(
    await service.forChat(person("p"), { kind: "direct", agentId: "ag" }),
  ).toEqual([]);
  expect(await code(service.bind("ag", direct).list())).toBe("not_found");
});

it("updates schedule, activity and texts", async () => {
  const { service, fakes } = setup();

  const receipt = await service.bind("ag", direct).update(
    "t1",
    double({
      schedule: {},
      isActive: false,
      request: "New",
    }),
  );

  expect(fakes.update).toHaveBeenCalledWith(
    "p",
    expect.objectContaining({
      expectedRevision: 4,
      trigger: { type: "once" },
      isActive: false,
      name: "name:New",
      action: { type: "agent", agentId: "ag", instruction: "prompt:New" },
    }),
  );
  expect(fakes.updateTexts).toHaveBeenCalledWith("t1", {
    request: "New",
    instruction: "ins",
  });
  expect(receipt.task.request).toBe("New");
});

it("updates the instruction alone, and nothing else without change", async () => {
  const { service, fakes } = setup();

  await service
    .bind("ag", direct)
    .update("t1", double({ instruction: "Other" }));
  expect(fakes.updateTexts).toHaveBeenCalledWith("t1", {
    request: "req",
    instruction: "Other",
  });

  fakes.updateTexts.mockClear();
  await service.bind("ag", direct).update("t1", {});
  const input = fakes.update.mock.calls[1]?.[1] as Stored;

  expect(fakes.updateTexts).not.toHaveBeenCalled();
  expect(input).not.toHaveProperty("name");
  expect(input).not.toHaveProperty("trigger");
  expect(input).not.toHaveProperty("isActive");
});

it("refuses to update a task of another agent or chat", async () => {
  const { service, fakes } = setup();
  const update = (): Promise<unknown> =>
    service.bind("ag", direct).update("t1", {});

  fakes.taskFind.mockResolvedValueOnce(null);
  expect(await code(update())).toBe("not_found");
  fakes.taskFind.mockResolvedValueOnce(task({ agentId: "other" }));
  expect(await code(update())).toBe("not_found");
  fakes.taskFind.mockResolvedValueOnce(
    task({ chat: { kind: "group", conversationId: "g" } }),
  );
  expect(await code(update())).toBe("not_found");
  fakes.taskFind.mockResolvedValueOnce(
    task({ chat: { kind: "direct", personId: "q" } }),
  );
  expect(await code(update())).toBe("not_found");
  fakes.taskFind.mockResolvedValueOnce(
    task({ chat: { kind: "group", conversationId: "x" } }),
  );
  expect(await code(service.bind("ag", group).update("t1", {}))).toBe(
    "not_found",
  );
});

it("translates a refused update", async () => {
  const { service, fakes } = setup();
  fakes.update.mockRejectedValueOnce(new AutomationError("forbidden"));

  expect(await code(service.bind("ag", direct).update("t1", {}))).toBe(
    "forbidden",
  );
});

it("deletes a task of the job", async () => {
  const { service, fakes } = setup();

  await service.bind("ag", direct).remove("t1");

  expect(fakes.delete).toHaveBeenCalledWith(
    "p",
    expect.objectContaining({ expectedRevision: 4, confirmed: true }),
  );

  fakes.delete.mockRejectedValueOnce(
    new AutomationError("conflict", { reason: "run_active" }),
  );
  expect(await code(service.bind("ag", direct).remove("t1"))).toBe(
    "run_active",
  );
});

it("lists the tasks of a page chat", async () => {
  const { service, fakes } = setup();

  const directTasks = await service.forChat(person("p"), {
    kind: "direct",
    agentId: "ag",
  });
  const groupTasks = await service.forChat(person("p"), {
    kind: "group",
    conversationId: "g",
  });

  expect(directTasks).toHaveLength(1);
  expect(groupTasks).toHaveLength(1);
  expect(fakes.listForChat).toHaveBeenNthCalledWith(
    1,
    { kind: "direct", personId: "p" },
    "ag",
  );
  expect(fakes.listForChat).toHaveBeenNthCalledWith(
    2,
    { kind: "group", conversationId: "g" },
    null,
  );
});

it("hides chats the person is not in", async () => {
  const { service, fakes } = setup();

  expect(
    await code(
      service.forChat(person("a", { isAgent: true }), {
        kind: "direct",
        agentId: "ag",
      }),
    ),
  ).toBe("not_found");
  fakes.members.mockResolvedValueOnce(["x"]);
  expect(
    await code(
      service.forChat(person("p"), { kind: "group", conversationId: "g" }),
    ),
  ).toBe("not_found");
});

it("pauses a task from the page", async () => {
  const { service, fakes } = setup();

  const view = await service.setActiveForPerson(person("p"), {
    taskId: "t1",
    isActive: false,
  });

  expect(view.id).toBe("t1");
  expect(fakes.setActive).toHaveBeenCalledWith(
    "p",
    expect.objectContaining({ isActive: false, expectedRevision: 4 }),
  );
});

it("refuses a malformed pause or a refused one", async () => {
  const { service, fakes } = setup();

  expect(
    await code(
      service.setActiveForPerson(person("p"), {
        taskId: "t1",
        isActive: "yes",
      }),
    ),
  ).toBe("invalid");
  fakes.setActive.mockRejectedValueOnce(
    new AutomationError("conflict", { reason: "time_required" }),
  );
  expect(
    await code(
      service.setActiveForPerson(person("p"), { taskId: "t1", isActive: true }),
    ),
  ).toBe("time_in_past");
  fakes.find.mockResolvedValueOnce(null);
  expect(
    await code(
      service.setActiveForPerson(person("p"), { taskId: "t1", isActive: true }),
    ),
  ).toBe("not_found");
});

it("fails a pause whose view vanished", async () => {
  const { service, fakes } = setup();
  fakes.find
    .mockResolvedValueOnce(double({ revision: 1 }))
    .mockResolvedValueOnce(null);

  expect(
    await code(
      service.setActiveForPerson(person("p"), { taskId: "t1", isActive: true }),
    ),
  ).toBe("not_found");
});

it("shows no next run for a paused task", async () => {
  const { service, fakes } = setup();
  fakes.find.mockResolvedValue(
    double({
      revision: 1,
      trigger: {},
      isActive: false,
      nextRunAt: "x",
    }),
  );

  const [view] = await service.forChat(person("p"), {
    kind: "direct",
    agentId: "ag",
  });

  expect(view?.nextRunAt).toBeNull();
});

it("names a missing user with an empty text", async () => {
  const { service, fakes } = setup();
  fakes.findById.mockResolvedValue(null);

  const [view] = await service.forChat(person("p"), {
    kind: "direct",
    agentId: "ag",
  });

  expect(view).toMatchObject({ agentName: "", requesterName: "" });
});

it("removes a task from the page", async () => {
  const { service, fakes } = setup();

  await service.removeForPerson(person("p"), "t1");

  expect(fakes.delete).toHaveBeenCalledTimes(1);
});

it("checks the task of the page", async () => {
  const { service, fakes } = setup();
  const remove = (id: unknown): Promise<unknown> =>
    service.removeForPerson(person("p"), id);

  expect(await code(remove(3))).toBe("invalid");
  expect(await code(remove(""))).toBe("invalid");
  fakes.taskFind.mockResolvedValueOnce(null);
  expect(await code(remove("t1"))).toBe("not_found");
  fakes.taskFind.mockResolvedValueOnce(
    task({ chat: { kind: "direct", personId: "q" } }),
  );
  expect(await code(remove("t1"))).toBe("not_found");
  fakes.taskFind.mockResolvedValueOnce(
    task({ chat: { kind: "group", conversationId: "g" } }),
  );
  await remove("t1");
  expect(fakes.delete).toHaveBeenCalledTimes(1);
});

it("reads a name once for several tasks", async () => {
  const { service, fakes } = setup();
  fakes.listForChat.mockResolvedValue([task(), task({ automationId: "t2" })]);

  const views = await service.forChat(person("p"), {
    kind: "direct",
    agentId: "ag",
  });

  expect(views).toHaveLength(2);
  expect(fakes.findById).toHaveBeenCalledTimes(2);
});
