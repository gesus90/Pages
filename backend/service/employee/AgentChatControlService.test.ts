import { expect, it, vi } from "vitest";

import { AgentChatControlService, modelLine } from "./AgentChatControlService";

import type { AgentChatControlDependencies } from "./AgentChatControlService";
import type { AgentChatScope } from "./AgentChatAccess";
import type { AgentChatControlTarget } from "@/definition/AgentChatControl";
import type { User } from "@/definition/User";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  background: vi.fn((...call: [string, () => Promise<void>]) => call[1]()),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: mocks.background,
}));

const viewer = { id: "viewer", displayName: "Vera" } as unknown as User;
const target = {
  kind: "direct",
  chatId: "c",
} as unknown as AgentChatControlTarget;
const choice = {
  connectionId: "c1",
  model: "m1",
  name: "Opus",
  provider: "anthropic",
  reasoningEfforts: ["high"],
  contextWindow: 10,
};

function scopeOf(overrides: Record<string, unknown>): AgentChatScope {
  return {
    agent: { id: "agent", displayName: "Alex" },
    employee: {
      connectionId: "own",
      model: "own-model",
      reasoningEffort: null,
    },
    kind: "direct",
    chatId: "c",
    sessionId: "s1",
    canControl: true,
    ...overrides,
  } as unknown as AgentChatScope;
}

interface Parts {
  readonly service: AgentChatControlService;
  readonly scope: ReturnType<typeof vi.fn>;
  readonly remove: ReturnType<typeof vi.fn>;
  readonly save: ReturnType<typeof vi.fn>;
  readonly find: ReturnType<typeof vi.fn>;
  readonly setNeedsRestart: ReturnType<typeof vi.fn>;
  readonly restart: ReturnType<typeof vi.fn>;
  readonly renew: ReturnType<typeof vi.fn>;
  readonly systemLine: ReturnType<typeof vi.fn>;
}

function setup(options: {
  readonly scope?: AgentChatScope;
  readonly stored?: unknown;
  readonly picked?: unknown;
  readonly now?: () => Date;
  readonly systemLine?: () => Promise<void>;
}): Parts {
  const parts = {
    scope: vi.fn(() => Promise.resolve(options.scope ?? scopeOf({}))),
    remove: vi.fn(() => Promise.resolve()),
    save: vi.fn(() => Promise.resolve()),
    find: vi.fn(() => Promise.resolve(options.stored ?? null)),
    setNeedsRestart: vi.fn(() => Promise.resolve()),
    restart: vi.fn(() => Promise.resolve()),
    renew: vi.fn(() => Promise.resolve()),
    systemLine: vi.fn(options.systemLine ?? (() => Promise.resolve())),
  };
  const dependencies = {
    store: {
      chatModels: () => ({
        remove: parts.remove,
        save: parts.save,
        find: parts.find,
      }),
      chatSessions: () => ({ setNeedsRestart: parts.setNeedsRestart }),
    },
    access: { scope: parts.scope },
    choices: {
      choices: vi.fn(() => Promise.resolve([choice])),
      connections: vi.fn(() => Promise.resolve([])),
      pick: vi.fn(() => options.picked ?? null),
    },
    lifecycle: { restart: parts.restart, renew: parts.renew },
    systemLine: parts.systemLine,
    ...(options.now ? { now: options.now } : {}),
  } as unknown as AgentChatControlDependencies;
  return { service: new AgentChatControlService(dependencies), ...parts };
}

it("names a model with its reasoning level", () => {
  expect(modelLine("Opus", null)).toBe("Opus");
  expect(modelLine("Opus", "high")).toBe("Opus · hoch");
  expect(modelLine("Opus", "custom")).toBe("Opus · custom");
});

it("gives the overview without and with a stored choice", async () => {
  const plain = await setup({}).service.overview(viewer, target);
  const stored = await setup({
    stored: { connectionId: "c1", model: "m1", reasoningEffort: "high" },
  }).service.overview(viewer, target);

  expect(plain).toMatchObject({
    agentId: "agent",
    agentName: "Alex",
    standard: { model: "own-model", name: "own-model" },
    override: null,
    canControl: true,
  });
  expect(stored.override).toEqual({
    connectionId: "c1",
    model: "m1",
    reasoningEffort: "high",
    name: "Opus",
  });
});

it("refuses control without the right", async () => {
  const { service } = setup({ scope: scopeOf({ canControl: false }) });

  await expect(service.setModel(viewer, target, null)).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("resets the model and restarts the session", async () => {
  const { service, remove, setNeedsRestart, restart, systemLine } = setup({});

  const overview = await service.setModel(viewer, target, null);

  expect(remove).toHaveBeenCalledWith({
    agentId: "agent",
    chatKind: "direct",
    chatId: "c",
  });
  expect(setNeedsRestart).toHaveBeenCalledWith("s1", true);
  expect(restart).toHaveBeenCalledWith(expect.anything(), "s1");
  expect(systemLine).toHaveBeenCalledWith(
    viewer,
    expect.objectContaining({
      text: "Vera hat Alex in diesem Chat auf das Standardmodell own-model zurückgesetzt.",
    }),
  );
  expect(overview.agentId).toBe("agent");
});

it("saves a chosen model with the injected clock", async () => {
  const { service, save, systemLine } = setup({
    picked: choice,
    now: () => new Date("2026-02-03T04:05:06.000Z"),
  });

  await service.setModel(viewer, target, {
    connectionId: "c1",
    model: "m1",
    reasoningEffort: "high",
  });

  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ connectionId: "c1", chatId: "c" }),
    { changedBy: "viewer", changedAt: "2026-02-03T04:05:06.000Z" },
  );
  expect(systemLine).toHaveBeenCalledWith(
    viewer,
    expect.objectContaining({
      text: "Vera hat Alex in diesem Chat auf Opus · hoch umgestellt.",
    }),
  );
});

it("uses the real clock without an injected one", async () => {
  const { service, save } = setup({ picked: choice });

  await service.setModel(viewer, target, {
    connectionId: "c1",
    model: "m1",
    reasoningEffort: null,
  });

  const [, saved] = save.mock.calls[0] as unknown as [
    unknown,
    { changedAt: string },
  ];
  expect(Number.isNaN(Date.parse(saved.changedAt))).toBe(false);
});

it("refuses a model outside the choice and a malformed one", async () => {
  const { service } = setup({});

  await expect(
    service.setModel(viewer, target, {
      connectionId: "c1",
      model: "m1",
      reasoningEffort: null,
    }),
  ).rejects.toMatchObject({ code: "modelNotAllowed" });
  await expect(
    service.setModel(viewer, target, { model: 1 }),
  ).rejects.toMatchObject({
    code: "invalidInput",
  });
});

it("does not switch a session that does not exist yet", async () => {
  const { service, setNeedsRestart } = setup({
    scope: scopeOf({ sessionId: null }),
  });

  await service.compact(viewer, target);

  expect(setNeedsRestart).not.toHaveBeenCalled();
});

it("compacts the session and announces it", async () => {
  const { service, restart, systemLine } = setup({});

  const scope = await service.compact(viewer, target);

  expect(scope.sessionId).toBe("s1");
  expect(restart).toHaveBeenCalledOnce();
  expect(systemLine).toHaveBeenCalledWith(
    viewer,
    expect.objectContaining({
      text: "Vera hat die Sitzung von Alex verdichtet.",
    }),
  );
});

it("renews the session of the chat", async () => {
  const { service, renew, systemLine } = setup({});

  await service.renew(viewer, target);

  expect(renew).toHaveBeenCalledWith(expect.anything(), "s1");
  expect(systemLine).toHaveBeenCalledWith(
    viewer,
    expect.objectContaining({
      text: "Vera hat die Sitzung von Alex neu gestartet.",
    }),
  );
});

it("renews nothing without a session", async () => {
  const { service, renew } = setup({ scope: scopeOf({ sessionId: null }) });

  await service.renew(viewer, target);

  expect(renew).not.toHaveBeenCalled();
});

it("logs a missing system line and a failing background job", async () => {
  mocks.logged.mockClear();
  const failure = new Error("boom");
  const { service, restart } = setup({
    systemLine: () => Promise.reject(failure),
  });
  restart.mockRejectedValueOnce(failure);

  await service.compact(viewer, target);
  await Promise.resolve();

  expect(mocks.logged).toHaveBeenCalledTimes(2);
  expect(mocks.logged).toHaveBeenCalledWith("AgentChatControlService", failure);
});
