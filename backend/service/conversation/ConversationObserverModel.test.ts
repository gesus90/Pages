import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { ChatError } from "@/backend/error/ChatErrors";
import { ConversationObserverError } from "@/backend/error/ConversationObserverError";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { picaAcpRunner } from "../chat/acp/PicaAcpRunners";

import { ConversationObserverModel } from "./ConversationObserverModel";

import type { Mock } from "vitest";
import type {
  ConversationObserverModelDependencies,
  ConversationObserverQuestion,
} from "./ConversationObserverModel";
import type {
  PlanSession,
  PlanSessionObserver,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";
import type { SimulatedConversationObserver } from "@/backend/agents/simulation/SimulatedConversationObserver";
import type { ResolvedAgentAssignment } from "../agents/AgentAssignmentResolution";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("../chat/acp/PicaAcpRunners", () => ({ picaAcpRunner: vi.fn() }));

const START = new Date("2026-03-04T12:00:00.000Z");

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const assignment = doubleOf<ResolvedAgentAssignment>({
  connection: { id: "conn-1" },
  model: "model-x",
});

const turn: PlanSessionTurn = {
  output: "answer text",
  sessionId: null,
  failure: null,
  errorCode: null,
  endedAt: "t",
  permissionDenials: 0,
  effective: {},
  events: [],
};

const routingQuestion = doubleOf<ConversationObserverQuestion>({
  conversationId: "c1",
  personIds: ["p1", "p2"],
  trigger: "m1",
  prompt: { instructions: "Do", prompt: "Now" },
  material: { kind: "routing", routing: { groupName: "G" } },
});
const summaryQuestion = doubleOf<ConversationObserverQuestion>({
  ...routingQuestion,
  material: { kind: "summary", summary: { groupName: "G" } },
});

let root = "";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "observer-model-test-"));
  vi.mocked(picaAcpRunner).mockReturnValue(
    doubleOf<ReturnType<typeof picaAcpRunner>>({ runOptions: vi.fn() }),
  );
});

afterEach(async () => {
  vi.clearAllMocks();
  await rm(root, { recursive: true, force: true });
});

type Dependencies = ConversationObserverModelDependencies;
type Open = NonNullable<Dependencies["plans"]>["open"];

interface Options {
  resolve?: (personId: string) => Promise<ResolvedAgentAssignment>;
  open?: Open;
  plans?: "none";
  simulation?: SimulatedConversationObserver;
  record?: () => Promise<void>;
  hasNow?: boolean;
}

interface Harness {
  readonly model: ConversationObserverModel;
  readonly record: Mock<Dependencies["runs"]["record"]>;
  readonly resolve: Mock<Dependencies["pica"]["resolve"]>;
  readonly open: Mock<Open>;
  readonly requireCurrent: Mock<Dependencies["pica"]["requireCurrent"]>;
}

function sessionOf(
  result: PlanSessionTurn | Error,
  close: () => Promise<unknown> = async () => undefined,
): PlanSession {
  return doubleOf<PlanSession>({
    turn:
      result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(result),
    close,
  });
}

function setup(options: Options = {}): Harness {
  const record = vi.fn<Dependencies["runs"]["record"]>(
    options.record ?? (async () => undefined),
  );
  const resolve = vi.fn<Dependencies["pica"]["resolve"]>(
    options.resolve ?? (async () => assignment),
  );
  const requireCurrent = vi.fn<Dependencies["pica"]["requireCurrent"]>(
    async () => undefined,
  );
  const open = vi.fn<Open>(options.open ?? (async () => sessionOf(turn)));
  const dependencies = doubleOf<Dependencies>({
    pica: { resolve, requireCurrent },
    plans: options.plans === "none" ? null : { open },
    runs: { record },
    simulation: options.simulation ?? null,
    directoryRoot: root,
    ...(options.hasNow === false ? {} : { now: () => START }),
  });
  return {
    model: new ConversationObserverModel(dependencies),
    record,
    resolve,
    open,
    requireCurrent,
  };
}

it("answers through an ACP session and records the success", async () => {
  const { model, record, open, resolve, requireCurrent } = setup();

  const output = await model.ask(routingQuestion);

  expect(output).toBe("answer text");
  expect(resolve).toHaveBeenCalledWith("p1");
  const input = open.mock.calls[0]?.[0];
  expect(input).toMatchObject({
    agent: assignment,
    userId: "p1",
    prompt: "Do\n\nNow",
    mcp: null,
    purpose: "observer",
    options: { access: "read_only", shell: false, web: false },
  });
  await input?.beforeStart?.();
  expect(requireCurrent).toHaveBeenCalledWith("p1", assignment);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: "c1",
      kind: "routing",
      trigger: "m1",
      personId: "p1",
      connectionId: "conn-1",
      model: "model-x",
      state: "succeeded",
      errorCode: null,
      inputTokens: null,
      startedAt: START.toISOString(),
    }),
  );
  expect(logEvent).not.toHaveBeenCalled();
  expect(await readdir(root)).toEqual([]);
});

it("sums the token usage a runner reports", async () => {
  const { model, record } = setup({
    open: async (input) => {
      const { journal } = input;
      if (journal === undefined) throw new Error("The session has no journal.");
      journal.update(doubleOf<Parameters<typeof journal.update>[0]>({}));
      journal.prompted(null);
      journal.prompted({ inputTokens: 3, outputTokens: 4, totalTokens: 7 });
      journal.prompted({ inputTokens: 1, outputTokens: 1, totalTokens: 2 });
      journal.prompted(
        doubleOf<Parameters<typeof journal.prompted>[0]>({
          inputTokens: -1,
          outputTokens: 1.5,
          totalTokens: "9",
        }),
      );
      journal.closed();
      return sessionOf(turn);
    },
  });

  await model.ask(summaryQuestion);

  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "summary",
      inputTokens: 4,
      outputTokens: 5,
      totalTokens: 9,
    }),
  );
});

it("lets the observer callbacks of the session do nothing", async () => {
  const observers: PlanSessionObserver[] = [];
  const { model } = setup({
    open: async (input, signal, observer) => {
      observers.push(observer);
      return sessionOf(turn);
    },
  });

  await model.ask(routingQuestion);

  const [observer] = observers;
  expect(
    observer?.started(
      doubleOf<Parameters<PlanSessionObserver["started"]>[0]>({}),
    ),
  ).toBeUndefined();
  expect(observer?.identified("s")).toBeUndefined();
});

it("uses the simulation instead of a model", async () => {
  const simulation = doubleOf<SimulatedConversationObserver>({
    route: vi.fn(() => "routed"),
    summarize: vi.fn(() => "summarized"),
  });
  const { model, open } = setup({ simulation });

  expect(await model.ask(routingQuestion)).toBe("routed");
  expect(await model.ask(summaryQuestion)).toBe("summarized");
  expect(open).not.toHaveBeenCalled();
});

it("tries the next person when access is denied", async () => {
  const { model, resolve, record } = setup({
    resolve: async (personId) => {
      if (personId === "p1") throw new AgentExecutionError("accessDenied");
      return assignment;
    },
  });

  await model.ask(routingQuestion);

  expect(resolve).toHaveBeenCalledTimes(2);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ personId: "p2", state: "succeeded" }),
  );
});

it("refuses when nobody's access admits the choice", async () => {
  const { model, record } = setup({
    resolve: async () => {
      throw new AgentExecutionError("accessDenied");
    },
  });

  await expect(model.ask(routingQuestion)).rejects.toMatchObject({
    code: "pica_access_denied",
  });
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      personId: "p1",
      state: "refused",
      errorCode: "pica_access_denied",
      connectionId: null,
      model: null,
      totalTokens: null,
    }),
  );
  expect(vi.mocked(logEvent).mock.calls[0]?.[0]).toMatchObject({
    level: "warn",
    metadata: { code: "pica_access_denied" },
  });
});

it("refuses without a person", async () => {
  const { model, record } = setup();

  await expect(
    model.ask(
      doubleOf<ConversationObserverQuestion>({
        ...routingQuestion,
        personIds: [],
      }),
    ),
  ).rejects.toMatchObject({ code: "observer_no_person" });
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({ personId: "" }),
  );
});

it("names the reason Pica's choice cannot be used", async () => {
  const cases: Array<[Error, string]> = [
    [new ChatError("disabled"), "pica_disabled"],
    [new ChatError("invalidInput"), "pica_model_unavailable"],
    [new AgentExecutionError("roleMissing"), "pica_model_missing"],
    [new AgentExecutionError("modelUnavailable"), "pica_model_unavailable"],
    [new Error("boom"), "observer_unavailable"],
  ];
  for (const [error, code] of cases) {
    const { model, resolve } = setup({
      resolve: async () => {
        throw error;
      },
    });

    await expect(model.ask(routingQuestion)).rejects.toMatchObject({ code });
    expect(resolve).toHaveBeenCalledTimes(1);
  }
});

it("refuses a choice the runner of Pica does not accept", async () => {
  vi.mocked(picaAcpRunner).mockImplementation(() => {
    throw new ChatError("acpProviderUnsupported");
  });
  const { model } = setup();

  await expect(model.ask(routingQuestion)).rejects.toMatchObject({
    code: "pica_model_unavailable",
  });
});

it("fails without an ACP path", async () => {
  const { model, record } = setup({ plans: "none" });

  await expect(model.ask(routingQuestion)).rejects.toMatchObject({
    code: "observer_unavailable",
  });
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      state: "failed",
      errorCode: "observer_unavailable",
    }),
  );
});

it("names the failure of a call by a stable code", async () => {
  const withCode = Object.assign(new Error("x"), { code: "rate_limit" });
  const badCode = Object.assign(new Error("x"), { code: "not valid!" });
  const numeric = Object.assign(new Error("x"), { code: 5 });
  const cases: Array<[unknown, string]> = [
    [new ConversationObserverError("timeout"), "timeout"],
    [withCode, "rate_limit"],
    [badCode, "observer_failed"],
    [numeric, "observer_failed"],
    [new Error("plain"), "observer_failed"],
    ["text", "observer_failed"],
  ];
  for (const [thrown, code] of cases) {
    const { model } = setup({
      open: async () => {
        throw thrown;
      },
    });

    await expect(model.ask(routingQuestion)).rejects.toMatchObject({ code });
  }
});

it("fails on a turn that did not complete", async () => {
  const failed: PlanSessionTurn = { ...turn, failure: "timeout" };
  const { model } = setup({ open: async () => sessionOf(failed) });

  await expect(model.ask(routingQuestion)).rejects.toMatchObject({
    code: "timeout",
  });
});

it("fails when the turn itself rejects", async () => {
  const { model } = setup({
    open: async () => sessionOf(new Error("turn failed")),
  });

  await expect(model.ask(routingQuestion)).rejects.toMatchObject({
    code: "observer_failed",
  });
});

it("logs a session that cannot be closed and still cleans up", async () => {
  const failure = new Error("close");
  const { model } = setup({
    open: async () =>
      sessionOf(turn, async () => {
        throw failure;
      }),
  });

  await model.ask(routingQuestion);

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationObserverModel",
    failure,
  );
  expect(await readdir(root)).toEqual([]);
});

it("logs a call that could not be stored", async () => {
  const failure = new Error("db");
  const { model } = setup({
    record: async () => {
      throw failure;
    },
  });

  expect(await model.ask(routingQuestion)).toBe("answer text");
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationObserverModel",
    failure,
  );
});

it("uses the clock of the process without a given one", async () => {
  const { model, record } = setup({ hasNow: false });

  await model.ask(routingQuestion);

  const stored = record.mock.calls[0]?.[0];
  expect(Date.parse(stored?.startedAt ?? "")).toBeGreaterThan(
    Date.now() - 60_000,
  );
});
