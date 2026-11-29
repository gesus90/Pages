import { beforeEach, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

const mocks = vi.hoisted(() => ({
  createPicaTools: vi.fn(),
  createPicaToolState: vi.fn(),
  logCaughtError: vi.fn(),
}));

vi.mock("../PicaTools", () => ({
  createPicaTools: mocks.createPicaTools,
  createPicaToolState: mocks.createPicaToolState,
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: mocks.logCaughtError,
}));

import { PicaAcpToolTurns } from "./PicaAcpToolTurns";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { PicaBridgeLease } from "./PicaBridge";

type Dependencies = ConstructorParameters<typeof PicaAcpToolTurns>[0];

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

interface ToolInput {
  readonly hasPagesAdministratorAccess: boolean;
  readonly authorize: () => Promise<void>;
  readonly onLimit: () => void;
}

function toolInputOf(): ToolInput {
  return doubleOf<ToolInput>(mocks.createPicaTools.mock.calls[0]?.[0]);
}

function describeOf(): Mock {
  return doubleOf<{ describe: Mock }>(
    mocks.createPicaTools.mock.results[0]?.value,
  ).describe;
}

const MESSAGE = { id: "m1", text: "hello" };

function contextOf(): RuntimeExecutionContext {
  return doubleOf<RuntimeExecutionContext>({ authorize: vi.fn() });
}

function bridgeOf(): {
  base: Record<string, Mock>;
  bridge: PicaBridgeLease;
} {
  const base = {
    setTurn: vi.fn((turn: unknown) => ({ turn })),
    reserveTurn: vi.fn((turn: unknown) => ({ reserved: turn })),
    activateTurn: vi.fn(() => true),
  };
  return { base, bridge: doubleOf<PicaBridgeLease>(base) };
}

function fullDependencies(): Dependencies {
  return doubleOf<Dependencies>({
    tools: { name: "tools" },
    sessions: { name: "sessions" },
    answerFiles: { name: "answerFiles" },
    agentBrowsers: { name: "agentBrowsers" },
    adminTools: {
      isAdministrator: vi.fn(async () => true),
      gate: vi.fn(),
    },
    agentDeletions: { name: "agentDeletions" },
    searchMemory: { name: "searchMemory" },
    readConversationContext: { name: "readConversationContext" },
    readOwnChat: { name: "readOwnChat" },
    logbook: { name: "logbook" },
    recipes: { name: "recipes" },
    attachHostFile: { name: "attachHostFile" },
    agentChat: { name: "agentChat" },
    generateImages: { name: "generateImages" },
    generateMedia: { name: "generateMedia" },
    readAttachments: { name: "readAttachments" },
    toolkit: { name: "toolkit" },
  });
}

function turnsOf(
  dependencies: Dependencies = fullDependencies(),
): PicaAcpToolTurns {
  return new PicaAcpToolTurns(dependencies, (turn) => `run-${turn}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  let counter = 0;
  mocks.createPicaToolState.mockImplementation(() => ({ state: ++counter }));
  mocks.createPicaTools.mockImplementation(() => ({
    describe: vi.fn(() => [{ name: "described" }]),
  }));
});

it("lists administrator tools for an administrator", async () => {
  const turns = turnsOf();

  const catalog = await turns.catalog("user");

  expect(catalog).toEqual([{ name: "described" }]);
  const input = toolInputOf();
  expect(input.hasPagesAdministratorAccess).toBe(true);
  await expect(input.authorize()).resolves.toBeUndefined();
  expect(describeOf()).toHaveBeenCalledWith({
    includeAdministrator: true,
  });
});

it("lists no administrator tools without administrator tooling", async () => {
  const turns = turnsOf(doubleOf<Dependencies>({}));

  await turns.catalog("user");

  expect(describeOf()).toHaveBeenCalledWith({
    includeAdministrator: false,
  });
});

it("lists no administrator tools when the right cannot be resolved", async () => {
  const failure = new Error("down");
  const turns = turnsOf(
    doubleOf<Dependencies>({
      adminTools: {
        isAdministrator: vi.fn().mockRejectedValue(failure),
        gate: vi.fn(),
      },
    }),
  );

  await turns.catalog("user");

  expect(mocks.logCaughtError).toHaveBeenCalledWith("PicaAcpJob", failure);
  expect(describeOf()).toHaveBeenCalledWith({
    includeAdministrator: false,
  });
});

it("binds only a newer turn and keeps the budget on rebind", () => {
  const turns = turnsOf();
  const { base, bridge } = bridgeOf();
  const context = contextOf();

  expect(turns.rebind(context, bridge, MESSAGE)).toBeNull();
  expect(turns.reserve(context, bridge, MESSAGE)).toBeNull();
  expect(turns.bind(1, context, bridge, MESSAGE)).not.toBeNull();
  expect(turns.bind(1, context, bridge, MESSAGE)).toBeNull();
  expect(turns.rebind(context, bridge, MESSAGE)).not.toBeNull();
  expect(turns.reserve(context, bridge, MESSAGE)).not.toBeNull();

  expect(base.setTurn).toHaveBeenCalledTimes(2);
  expect(base.reserveTurn).toHaveBeenCalledTimes(1);
  expect(mocks.createPicaToolState).toHaveBeenCalledTimes(1);
  const turn = base.setTurn.mock.calls[0]?.[0] as {
    id: string;
    answerTurn: number;
    context: unknown;
  };
  expect(turn).toMatchObject({ id: "m1", answerTurn: 1, context });
});

it("passes every dependency and the message to the tools of a turn", () => {
  const turns = turnsOf();
  const { bridge } = bridgeOf();
  const context = contextOf();

  turns.bind(2, context, bridge, { ...MESSAGE, confirmationText: "yes" });

  const input = toolInputOf();
  const state: unknown = mocks.createPicaTools.mock.calls[0]?.[1];
  expect(state).toEqual({ state: 1 });
  expect(input).toMatchObject({
    message: "hello",
    confirmationText: "yes",
    planTurnId: "m1",
    answerRunId: "run-2",
    authorize: context.authorize,
    answerFiles: { name: "answerFiles" },
    searchMemory: { name: "searchMemory" },
    readConversationContext: { name: "readConversationContext" },
    readOwnChat: { name: "readOwnChat" },
    logbook: { name: "logbook" },
    recipes: { name: "recipes" },
    attachHostFile: { name: "attachHostFile" },
    agentChat: { name: "agentChat" },
    generateImages: { name: "generateImages" },
    generateMedia: { name: "generateMedia" },
    readAttachments: { name: "readAttachments" },
    toolkit: { name: "toolkit" },
  });
});

it("omits absent optional dependencies and the confirmation text", () => {
  const turns = turnsOf(doubleOf<Dependencies>({}));
  const { bridge } = bridgeOf();

  turns.bind(1, contextOf(), bridge, MESSAGE);

  const input = toolInputOf();
  expect(Object.keys(input)).not.toContain("confirmationText");
  expect(Object.keys(input)).not.toContain("answerFiles");
  expect(Object.keys(input)).not.toContain("toolkit");
});

it("aborts the job when a turn reaches its budget", () => {
  const turns = turnsOf();
  const { bridge } = bridgeOf();
  turns.bind(1, contextOf(), bridge, MESSAGE);

  toolInputOf().onLimit();

  expect(turns.signal.aborted).toBe(true);
  expect(turns.signal.reason).toBe("stepLimit");
});

it("refuses to activate without a bound turn or with an old turn", () => {
  const turns = turnsOf();
  const { base, bridge } = bridgeOf();
  const context = contextOf();

  expect(turns.activate(context, bridge, MESSAGE, null)).toBe(false);
  turns.bind(3, context, bridge, MESSAGE);
  expect(turns.activate(context, bridge, MESSAGE, 3)).toBe(false);
  expect(base.activateTurn).not.toHaveBeenCalled();
});

it("keeps the budget when the reserved turn continues the running one", () => {
  const turns = turnsOf();
  const { base, bridge } = bridgeOf();
  const context = contextOf();
  turns.bind(1, context, bridge, MESSAGE);

  expect(turns.activate(context, bridge, MESSAGE, null)).toBe(true);

  expect(mocks.createPicaToolState).toHaveBeenCalledTimes(1);
  expect(base.activateTurn.mock.calls[0]?.[0]).toMatchObject({ answerTurn: 1 });
});

it("starts a fresh budget when the reserved turn is a later one", () => {
  const turns = turnsOf();
  const { base, bridge } = bridgeOf();
  const context = contextOf();
  turns.bind(1, context, bridge, MESSAGE);

  expect(turns.activate(context, bridge, MESSAGE, 4)).toBe(true);

  expect(mocks.createPicaToolState).toHaveBeenCalledTimes(2);
  expect(base.activateTurn.mock.calls[0]?.[0]).toMatchObject({ answerTurn: 4 });
  expect(turns.bind(4, context, bridge, MESSAGE)).toBeNull();
});

it("keeps the turn when the bridge refuses the activation", () => {
  const turns = turnsOf();
  const { base, bridge } = bridgeOf();
  const context = contextOf();
  turns.bind(1, context, bridge, MESSAGE);
  base.activateTurn.mockReturnValue(false);

  expect(turns.activate(context, bridge, MESSAGE, 4)).toBe(false);

  expect(turns.bind(2, context, bridge, MESSAGE)).not.toBeNull();
});
