import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ConversationDeliveryRepository } from "@/backend/database/repositories/conversation/ConversationDeliveryRepository";
import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { AgentJobAnswerError } from "@/backend/error/AgentJobAnswerError";
import { logEvent } from "@/backend/logging/Logger";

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

function postedReplies(): { text: string; notice: string | null }[] {
  return mocks.post.mock.calls.map((call) => call[3]);
}

it("waits for a busy agent and asks again", async () => {
  const { runner, answer, wait } = setup();
  answer
    .mockRejectedValueOnce(new AgentEmployeeError("busy"))
    .mockResolvedValueOnce("later");

  expect(await runner.run(jobOf())).toBe(REPLY);

  expect(wait).toHaveBeenCalledWith(5_000);
  expect(postedReplies()[0]).toMatchObject({ text: "later" });
});

it("gives up on an agent that stays busy for six hours", async () => {
  let milliseconds = 0;
  const { runner, answer } = setup({
    clock: () => new Date(milliseconds),
  });
  answer.mockImplementation(async () => {
    milliseconds += 7 * 3_600_000;
    throw new AgentEmployeeError("busy");
  });

  await runner.run(jobOf());

  expect(postedReplies()[0]).toMatchObject({ notice: "agent_failed" });
});

it("starts a cancelled or passing failed answer once more", async () => {
  const { runner, answer, wait } = setup();
  answer
    .mockRejectedValueOnce(new AgentJobAnswerError("stopped", "cancelled"))
    .mockResolvedValueOnce("again");

  expect(await runner.run(jobOf())).toBe(REPLY);
  expect(wait).not.toHaveBeenCalled();
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      event: "conversation.agent_reply.retried",
      metadata: {
        conversationId: "c1",
        agentId: "a1",
        code: "cancelled",
        stage: null,
      },
    }),
  );

  const transient = new AgentJobAnswerError("failed", "plan_step_failed", {
    stage: "start",
  });
  answer.mockRejectedValueOnce(transient).mockResolvedValueOnce("again");
  await runner.run(jobOf({ trigger: "t2" }));
  expect(wait).toHaveBeenCalledWith(1_000);
  expect(logEvent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      metadata: {
        conversationId: "c1",
        agentId: "a1",
        code: "plan_step_failed",
        stage: "start",
      },
    }),
  );
});

it("retries only once and never after a stop", async () => {
  const { runner, answer } = setup();
  answer.mockRejectedValue(new AgentJobAnswerError("stopped", "cancelled"));

  await runner.run(jobOf());
  expect(answer).toHaveBeenCalledTimes(2);

  answer.mockClear();
  answer.mockImplementation(async (request) => {
    runner.stop("c1", "a1");
    expect(request.signal?.aborted).toBe(true);
    throw new AgentJobAnswerError("stopped", "cancelled");
  });
  await runner.run(jobOf({ trigger: "t2" }));
  expect(answer).toHaveBeenCalledTimes(1);
});

it("does not retry a failure that is neither cancelled nor transient", async () => {
  const { runner, answer } = setup();
  answer.mockRejectedValue(new AgentJobAnswerError("failed", "other_failure"));

  await runner.run(jobOf());

  expect(answer).toHaveBeenCalledTimes(1);
});

it("fails when the answered message is missing", async () => {
  const { runner, dependencies } = setup();
  vi.mocked(dependencies.messages.find).mockResolvedValue(null);

  await runner.run(jobOf());

  expect(postedReplies()[0]).toMatchObject({ notice: "agent_failed" });
});

it("falls back to the real clock and the default pauses", async () => {
  vi.useFakeTimers();
  const built = setup({ withWait: false });
  const { runner, answer } = built;
  Object.assign(built.dependencies, { now: undefined });
  const dependencies = { ...built.dependencies };
  delete (dependencies as { now?: unknown }).now;
  const plain = new ConversationReplyRunner(dependencies);
  answer
    .mockRejectedValueOnce(new AgentEmployeeError("busy"))
    .mockRejectedValueOnce(
      new AgentJobAnswerError("failed", "plan_step_failed", { stage: "start" }),
    )
    .mockResolvedValueOnce("later");

  const running = plain.run(jobOf());
  await vi.advanceTimersByTimeAsync(5_000);
  await vi.advanceTimersByTimeAsync(1_000);

  expect(await running).toBe(REPLY);
  expect(runner).toBeDefined();
});
