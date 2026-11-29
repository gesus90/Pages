import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ConversationDeliveryRepository } from "@/backend/database/repositories/conversation/ConversationDeliveryRepository";
import { logCaughtError } from "@/backend/logging/Logger";

import { ConversationAccounts } from "./ConversationDirectory";
import { ConversationReplyRunner } from "./ConversationReplyRunner";

import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type {
  ConversationMessage,
  ConversationKind,
} from "@/definition/Conversation";
import type { ConversationDeliveryIntent } from "@/definition/ConversationRecipientDelivery";
import type { User } from "@/definition/User";
import type { ConversationAgentRequest } from "./ConversationAgentReplies";
import type { ConversationAccount } from "./ConversationDirectory";
import type {
  ConversationReplyJob,
  ConversationReplyRunnerDependencies,
} from "./ConversationReplyRunner";

const mocks = vi.hoisted(() => ({
  forTurn: vi.fn(),
  record: vi.fn(),
  openLive: vi.fn(),
  post: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("./ConversationReplyContext", () => ({
  ConversationReplyContext: class {
    public forTurn = mocks.forTurn;
  },
}));
vi.mock("./ConversationReplyDeliveries", () => ({
  ConversationReplyDeliveries: class {
    public record = mocks.record;
  },
}));
vi.mock("./ConversationReplyLiveAnswer", () => ({
  openReplyLiveAnswer: mocks.openLive,
}));
vi.mock("./ConversationReplyPosting", () => ({
  postConversationReply: mocks.post,
}));

const TIME = "2026-02-03T04:05:06.000Z";
const REPLY: ConversationMessage = {
  id: "r1",
  conversationId: "c1",
  clientMessageId: "reply-o1",
  sender: { id: "a1", kind: "agent", name: "A1", color: null },
  text: "the answer",
  createdAt: TIME,
  mentions: [],
  attachments: [],
  links: [],
};

function user(id: string, overrides: Partial<User> = {}): User {
  return {
    id,
    username: id,
    displayName: id.toUpperCase(),
    role: "employee",
    isActive: true,
    mustChangePassword: false,
    ...overrides,
  };
}

function account(person: User): ConversationAccount {
  return {
    user: person,
    participant: {
      id: person.id,
      kind: person.isAgent === true ? "agent" : "human",
      name: `Name ${person.id}`,
      color: null,
    },
    role: "",
    isAvailable: true,
  };
}

function accountsOf(
  agent: User = user("a1", { isAgent: true }),
): ConversationAccounts {
  return new ConversationAccounts(
    new Map([
      ["u1", account(user("u1"))],
      ["a1", account(agent)],
      ["a2", account(user("a2", { isAgent: true }))],
    ]),
  );
}

function jobOf(
  options: {
    readonly trigger?: string;
    readonly agentId?: string;
    readonly conversationId?: string;
    readonly delivery?: ConversationDeliveryIntent;
    readonly person?: User;
    readonly contextMessageIds?: readonly string[];
    readonly kind?: ConversationKind;
  } = {},
): ConversationReplyJob {
  return {
    round: {
      originMessageId: "o1",
      conversation: {
        id: options.conversationId ?? "c1",
        kind: options.kind ?? "group",
        name: "Team",
        lastActivityAt: TIME,
        isMuted: false,
        unreadCount: 0,
      },
      memberIds: ["u1", "a1", "a2"],
      person: options.person ?? user("u1"),
    },
    agentId: options.agentId ?? "a1",
    trigger: "mention",
    triggerMessageId: options.trigger ?? "t1",
    reason: "reason",
    ...(options.delivery ? { delivery: options.delivery } : {}),
    ...(options.contextMessageIds
      ? { contextMessageIds: options.contextMessageIds }
      : {}),
  };
}

function stored(id: string, text = "question"): StoredConversationMessage {
  return {
    id,
    sequence: 1,
    conversationId: "c1",
    senderId: "u1",
    clientMessageId: id,
    text,
    mentions: [],
    createdAt: TIME,
    voice: null,
    notice: null,
  };
}

function deferred(): { readonly promise: Promise<void>; resolve(): void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type Answer = (request: ConversationAgentRequest) => Promise<string>;

interface Setup {
  readonly runner: ConversationReplyRunner;
  readonly dependencies: ConversationReplyRunnerDependencies;
  readonly answer: ReturnType<typeof vi.fn<Answer>>;
  readonly steer: ReturnType<typeof vi.fn>;
  readonly setTargetState: ReturnType<typeof vi.fn>;
  readonly publish: ReturnType<typeof vi.fn>;
  readonly eventPublish: ReturnType<typeof vi.fn>;
  readonly wait: ReturnType<typeof vi.fn>;
  readonly findForMember: ReturnType<typeof vi.fn>;
  readonly read: ReturnType<typeof vi.fn<() => Promise<ConversationAccounts>>>;
}

function setup(
  options: {
    readonly accounts?: ConversationAccounts;
    readonly withWait?: boolean;
    readonly clock?: () => Date;
    readonly extra?: Partial<ConversationReplyRunnerDependencies>;
    readonly withSteer?: boolean;
  } = {},
): Setup {
  const answer = vi.fn<Answer>(async () => "the answer");
  const steer = vi.fn(async () => false);
  const setTargetState = vi.fn(async () => undefined);
  const publish = vi.fn();
  const eventPublish = vi.fn();
  const wait = vi.fn(async () => undefined);
  const findForMember = vi.fn(async () => jobOf().round.conversation);
  const read = vi.fn(async () => options.accounts ?? accountsOf());
  const dependencies: ConversationReplyRunnerDependencies = {
    conversations: { findForMember },
    messages: {
      find: vi.fn(async (conversationId: string, id: string) => stored(id)),
      history: vi.fn(),
      insert: vi.fn(),
      contextCount: vi.fn(),
    },
    directory: { read },
    runner: {
      answer,
      ...(options.withSteer === false ? {} : { steer }),
    },
    rounds: {
      setTargetState,
      deliveries: new ConversationDeliveryRepository({
        query: vi.fn(async () => []),
        execute: vi.fn(async () => undefined),
      }),
    },
    contexts: { promptContext: vi.fn() },
    events: { publish: eventPublish },
    publisher: { publish },
    agentFiles: { select: vi.fn(), open: vi.fn() },
    attachments: {
      stage: vi.fn(),
      bind: vi.fn(),
      release: vi.fn(),
      open: vi.fn(),
    },
    content: { describe: vi.fn() },
    now: options.clock ?? (() => new Date(TIME)),
    ...(options.withWait === false ? {} : { wait }),
    ...options.extra,
  };
  return {
    runner: new ConversationReplyRunner(dependencies),
    dependencies,
    answer,
    steer,
    setTargetState,
    publish,
    eventPublish,
    wait,
    findForMember,
    read,
  };
}

beforeEach(() => {
  mocks.forTurn.mockReset().mockResolvedValue({
    prompt: "prompt",
    attachments: [],
    throughSequence: 4,
  });
  mocks.record.mockReset().mockResolvedValue(undefined);
  mocks.openLive.mockReset().mockResolvedValue(undefined);
  mocks.post.mockReset().mockImplementation(
    async (
      host: {
        now(): string;
        setState(
          job: ConversationReplyJob,
          state: string,
          details: object,
        ): Promise<void>;
      },
      job: ConversationReplyJob,
      accounts: unknown,
      reply: { notice: string | null },
    ) => {
      await host.setState(job, reply.notice === null ? "answered" : "failed", {
        replyMessageId: "r1",
      });
      return reply.notice === null ? REPLY : null;
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
});

it("lets the limit win over a waiting chat in the queued messages", async () => {
  const { runner, answer } = setup();
  const gate = deferred();
  answer.mockImplementation(async (request) => {
    await gate.promise;
    request.onQueued?.();
    return "ok";
  });
  const running = runner.run(jobOf({ agentId: "a1" }));
  const other = runner.run(jobOf({ agentId: "a2" }));
  await vi.waitFor(() => {
    expect(runner.workingAgentIds("c1")).toHaveLength(2);
  });
  const held = runner.holdUntilIdle("c1", "t1", ["a1"]);
  const heldLater = runner.holdUntilIdle("c1", "t9", ["a2"]);
  expect(runner.queuedMessages("c1")).toEqual(
    new Map([
      ["t1", "chat"],
      ["t9", "chat"],
    ]),
  );
  expect(runner.queuedFor("c1", "a1")).toBe(1);
  expect(runner.queuedFor("none", "a1")).toBe(0);
  gate.resolve();
  await Promise.all([running, other, held, heldLater]);
  expect(runner.queuedMessages("c1")).toEqual(new Map());
});

it("keeps a limit when a chat wait of the same message follows it", async () => {
  const { runner, answer } = setup();
  const gate = deferred();
  answer.mockImplementation(async (request) => {
    if (request.agent.id === "a1") request.onQueued?.();
    await gate.promise;
    return "ok";
  });
  const first = runner.run(jobOf({ agentId: "a1", trigger: "t1" }));
  const second = runner.run(jobOf({ agentId: "a2", trigger: "t9" }));
  await vi.waitFor(() => {
    expect(runner.queuedFor("c1", "a1")).toBe(1);
    expect(runner.workingAgentIds("c1")).toHaveLength(2);
  });

  const held = runner.holdUntilIdle("c1", "t1", ["a2"]);

  expect(runner.queuedFor("c1", "a2")).toBe(1);
  expect(runner.queuedMessages("c1")).toEqual(new Map([["t1", "limit"]]));
  gate.resolve();
  await Promise.all([first, second, held]);
});

it("does not hold a message for agents that are idle", async () => {
  const { runner, publish } = setup();

  await runner.holdUntilIdle("c1", "t1", ["a1"]);

  expect(publish).not.toHaveBeenCalled();
});

it("releases a held message only when all its agents ended", async () => {
  const { runner, answer } = setup();
  const gateOne = deferred();
  const gateTwo = deferred();
  answer.mockImplementation(async (request) => {
    await (request.person.id === "u1" && runner.workingAgentIds("c1").length < 2
      ? gateOne.promise
      : gateTwo.promise);
    return "ok";
  });
  const one = runner.run(jobOf({ agentId: "a1" }));
  await vi.waitFor(() => {
    expect(runner.workingAgentIds("c1")).toEqual(["a1"]);
  });
  const two = runner.run(jobOf({ agentId: "a2" }));
  await vi.waitFor(() => {
    expect(runner.workingAgentIds("c1")).toHaveLength(2);
  });
  let isReleased = false;
  const held = runner.holdUntilIdle("c1", "t5", ["a1", "a2"]).then(() => {
    isReleased = true;
  });
  const other = runner.holdUntilIdle("c1", "t6", ["a2"]);

  gateOne.resolve();
  await one;
  await Promise.resolve();
  expect(isReleased).toBe(false);
  gateTwo.resolve();
  await Promise.all([two, held, other]);
  expect(isReleased).toBe(true);
});

function steerSetup(): Setup & { readonly gate: ReturnType<typeof deferred> } {
  const built = setup();
  const gate = deferred();
  built.answer.mockImplementationOnce(async () => {
    await gate.promise;
    return "first";
  });
  built.steer.mockResolvedValue(true);
  return { ...built, gate };
}

async function startFirst(
  built: Setup,
  job = jobOf(),
): Promise<{ readonly done: Promise<unknown> }> {
  const first = built.runner.run(job);
  await vi.waitFor(() => {
    expect(built.runner.workingAgentIds(job.round.conversation.id)).toContain(
      job.agentId,
    );
  });
  return { done: first };
}

it("hands a later round to the running answer and settles it with that answer", async () => {
  const built = steerSetup();
  const { runner, gate, steer, setTargetState } = built;
  const { done: first } = await startFirst(built);

  const second = jobOf({ trigger: "t2", delivery: "steer" });
  expect(await runner.run(second)).toBeNull();

  expect(steer).toHaveBeenCalledWith(
    expect.objectContaining({ lastMessage: "question" }),
  );
  expect(mocks.record).toHaveBeenCalledWith(second, "injected");
  expect(runner.steeredMessages("c1")).toEqual(new Map([["t2", ["a1"]]]));
  expect(runner.steeredMessages("other")).toEqual(new Map());
  expect(runner.queuedMessages("c1")).toEqual(new Map([["t2", "chat"]]));
  gate.resolve();
  await first;

  expect(setTargetState).toHaveBeenCalledWith(
    { originMessageId: "o1", agentId: "a1", triggerMessageId: "t2" },
    expect.objectContaining({ state: "answered", replyMessageId: "r1" }),
  );
  expect(runner.steeredMessages("c1")).toEqual(new Map());
  expect(runner.queuedMessages("c1")).toEqual(new Map());
});

it("groups the steered messages by message and conversation", async () => {
  const built = setup();
  const gate = deferred();
  built.answer.mockImplementation(async () => {
    await gate.promise;
    return "first";
  });
  built.steer.mockResolvedValue(true);
  const jobs = [
    jobOf({ agentId: "a1" }),
    jobOf({ agentId: "a2" }),
    jobOf({ agentId: "a1", conversationId: "c2" }),
  ];
  const running = (
    await Promise.all(jobs.map((job) => startFirst(built, job)))
  ).map((started) => started.done);

  await built.runner.run(jobOf({ agentId: "a1", trigger: "t2" }));
  await built.runner.run(jobOf({ agentId: "a2", trigger: "t2" }));
  await built.runner.run(
    jobOf({ agentId: "a1", trigger: "t3", conversationId: "c2" }),
  );

  expect(built.runner.steeredMessages("c1")).toEqual(
    new Map([["t2", ["a1", "a2"]]]),
  );
  gate.resolve();
  await Promise.all(running);
});

it("settles steered rounds as failed with the hint when the answer fails", async () => {
  const built = setup();
  const gate = deferred();
  built.answer.mockImplementationOnce(async () => {
    await gate.promise;
    throw new Error("boom");
  });
  built.steer.mockResolvedValue(true);
  const { done: first } = await startFirst(built);
  await built.runner.run(jobOf({ trigger: "t2" }));

  gate.resolve();
  await first;

  expect(built.setTargetState).toHaveBeenCalledWith(
    { originMessageId: "o1", agentId: "a1", triggerMessageId: "t2" },
    expect.objectContaining({ state: "failed", notice: "agent_failed" }),
  );
});

it("settles steered rounds without a reply when the answer stored none", async () => {
  const built = setup();
  const gate = deferred();
  built.answer.mockImplementationOnce(async () => {
    await gate.promise;
    return "first";
  });
  built.steer.mockResolvedValue(true);
  mocks.post.mockResolvedValue(null);
  const { done: first } = await startFirst(built);
  await built.runner.run(jobOf({ trigger: "t2" }));

  gate.resolve();
  await first;

  const settle = built.setTargetState.mock.calls.find(
    (call) => call[0].triggerMessageId === "t2" && call[1].state === "answered",
  );
  expect(settle?.[1]).not.toHaveProperty("replyMessageId");
});

it("waits for its own turn when the running answer takes no round", async () => {
  const built = steerSetup();
  built.steer.mockResolvedValue(false);
  const { done: first } = await startFirst(built);

  const second = built.runner.run(jobOf({ trigger: "t2" }));
  await vi.waitFor(() => {
    expect(built.runner.queuedFor("c1", "a1")).toBe(1);
  });
  expect(mocks.record).toHaveBeenCalledWith(expect.anything(), "queued");
  built.gate.resolve();

  expect(await Promise.all([first, second])).toEqual([REPLY, REPLY]);
  expect(built.answer).toHaveBeenCalledTimes(2);
});

it.each(["task", "after"] as const)(
  "queues a round with the %s intent behind the running answer",
  async (delivery) => {
    const built = steerSetup();
    const { done: first } = await startFirst(built);

    const second = built.runner.run(jobOf({ trigger: "t2", delivery }));
    built.gate.resolve();
    await Promise.all([first, second]);

    expect(built.steer).not.toHaveBeenCalled();
    expect(built.answer).toHaveBeenCalledTimes(2);
  },
);

it("queues the round when the runner cannot steer", async () => {
  const built = setup({ withSteer: false });
  const gate = deferred();
  built.answer.mockImplementationOnce(async () => {
    await gate.promise;
    return "first";
  });
  const { done: first } = await startFirst(built);

  const second = built.runner.run(jobOf({ trigger: "t2" }));
  gate.resolve();
  await Promise.all([first, second]);

  expect(built.answer).toHaveBeenCalledTimes(2);
});

it("does not steer while the earlier round has not started its answer", async () => {
  const built = setup();
  const gate = deferred();
  built.read.mockImplementationOnce(() =>
    gate.promise.then(() => accountsOf()),
  );

  const first = built.runner.run(jobOf());
  const second = built.runner.run(jobOf({ trigger: "t2" }));
  gate.resolve();
  await Promise.all([first, second]);

  expect(built.steer).not.toHaveBeenCalled();
});

it.each([
  { name: "a missing agent", accounts: new ConversationAccounts(new Map()) },
  { name: "an account that is no agent", accounts: accountsOf(user("a1")) },
  {
    name: "an inactive agent",
    accounts: accountsOf(user("a1", { isAgent: true, isActive: false })),
  },
])("does not steer into $name", async ({ accounts }) => {
  const built = steerSetup();
  const { done: first } = await startFirst(built);
  built.read.mockResolvedValue(accounts);

  const second = built.runner.run(jobOf({ trigger: "t2" }));
  built.gate.resolve();
  await Promise.all([first, second]);

  expect(built.steer).not.toHaveBeenCalled();
});

it("queues the round and logs when handing it over fails", async () => {
  const built = steerSetup();
  const { done: first } = await startFirst(built);
  const error = new Error("steer");
  built.steer.mockRejectedValue(error);

  const second = built.runner.run(jobOf({ trigger: "t2" }));
  built.gate.resolve();
  await Promise.all([first, second]);

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentReplies",
    error,
  );
  expect(built.answer).toHaveBeenCalledTimes(2);
});

it("lets a later round run after an earlier one failed to start", async () => {
  const built = setup();
  built.read.mockRejectedValueOnce(new Error("directory down"));

  const first = built.runner.run(jobOf());
  const second = built.runner.run(jobOf({ trigger: "t2", delivery: "task" }));

  await expect(first).rejects.toThrow("directory down");
  expect(await second).toBe(REPLY);
});
