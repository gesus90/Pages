import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ConversationDeliveryRepository } from "@/backend/database/repositories/conversation/ConversationDeliveryRepository";
import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import { CONVERSATION_TEXT_MAXIMUM_LENGTH } from "@/definition/Conversation";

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
import type { LiveAnswerSink } from "./ConversationLiveAnswer";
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

function liveSink(): LiveAnswerSink {
  return {
    start: vi.fn(),
    complete: vi.fn(),
    journaled: vi.fn(),
    thought: vi.fn(),
    cancelTools: vi.fn(),
    useModel: vi.fn(),
    finish: vi.fn(),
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

it("answers a message as the agent and announces the work", async () => {
  const { runner, answer, setTargetState, publish, eventPublish } = setup();
  const live = liveSink();
  mocks.openLive.mockResolvedValue(live);
  let seen: { agents: string[]; jobId: string | undefined } | undefined;
  answer.mockImplementation(async (request) => {
    seen = {
      agents: runner.workingAgentIds("c1"),
      jobId: runner.workingJobs("c1").get("a1")?.jobId,
    };
    request.onAdmitted?.();
    return "  the answer  ";
  });

  const message = await runner.run(jobOf());

  expect(message).toBe(REPLY);
  expect(seen?.agents).toEqual(["a1"]);
  expect(seen?.jobId).toEqual(expect.any(String));
  expect(runner.workingAgentIds("c1")).toEqual([]);
  expect(postedReplies()).toEqual([
    expect.objectContaining({ text: "the answer", notice: null }),
  ]);
  expect(live.start).toHaveBeenCalled();
  expect(setTargetState).toHaveBeenCalledWith(
    { originMessageId: "o1", agentId: "a1", triggerMessageId: "t1" },
    { state: "running", updatedAt: TIME },
  );
  expect(setTargetState).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ state: "answered", replyMessageId: "r1" }),
  );
  expect(eventPublish).toHaveBeenCalledWith({
    kind: "typing",
    conversationId: "c1",
    participantId: "a1",
    isTyping: true,
    recipientIds: ["u1", "a1", "a2"],
  });
  expect(eventPublish).toHaveBeenLastCalledWith(
    expect.objectContaining({ isTyping: false }),
  );
  expect(publish).toHaveBeenCalledWith({
    type: "conversation.changed",
    id: "c1",
  });
  expect(mocks.record).toHaveBeenCalledWith(expect.anything(), "started");
  expect(mocks.post.mock.calls[0]?.[0].now()).toBe(TIME);
});

it("hands the request of the turn to the agent", async () => {
  const { runner, answer, dependencies } = setup({
    extra: {
      attachments: {
        stage: vi.fn(),
        bind: vi.fn(),
        release: vi.fn(),
        open: vi.fn().mockResolvedValue({ stream: "stream" }),
      },
    },
  });
  vi.mocked(dependencies.messages.find).mockImplementation(
    async (conversationId: string, id: string) => stored(id, `text of ${id}`),
  );
  mocks.forTurn.mockResolvedValue({
    prompt: "prompt",
    attachments: [],
    throughSequence: 4,
  });
  let request: ConversationAgentRequest | undefined;
  answer.mockImplementation(async (received) => {
    request = received;
    return "ok";
  });

  await runner.run(jobOf({ contextMessageIds: ["x1", "x2"] }));

  expect(request).toMatchObject({
    lastMessage: "text of t1",
    throughSequence: 4,
    attachments: [],
  });
  expect(request?.prompt).toContain(
    "prompt\n## Nachrichten seit deiner letzten Nachricht",
  );
  expect(request?.prompt).toContain("Name u1: text of x1");
  expect(request?.prompt).toContain("Name u1: text of x2");
  expect(await request?.openAttachment?.("att")).toBe("stream");
  expect(dependencies.attachments.open).toHaveBeenCalledWith(
    expect.objectContaining({ id: "a1" }),
    { attachmentId: "att", variant: "original" },
  );
  const turn = await request?.prepareTurn?.(7, true);
  expect(turn?.throughSequence).toBe(4);
  expect(mocks.forTurn).toHaveBeenLastCalledWith(
    expect.objectContaining({ afterSequence: 7, deliveredThrough: 0 }),
  );
});

it("resumes a session at its stored position", async () => {
  const deliveredThrough = vi.fn(async () => 12);
  const { runner, answer, dependencies } = setup();
  Object.assign(dependencies.runner, { deliveredThrough });
  let request: ConversationAgentRequest | undefined;
  answer.mockImplementation(async (received) => {
    request = received;
    return "ok";
  });

  await runner.run(jobOf({ contextMessageIds: [] }));
  await request?.prepareTurn?.(null, true);

  expect(mocks.forTurn).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ afterSequence: null, deliveredThrough: 12 }),
  );
  expect(mocks.forTurn).toHaveBeenLastCalledWith(
    expect.objectContaining({ deliveredThrough: 12 }),
  );
  expect(request?.prompt).toBe("prompt");
});

it("skips the lines of notices and missing messages in the bundled context", async () => {
  const { runner, answer, dependencies } = setup();
  vi.mocked(dependencies.messages.find).mockImplementation(
    async (conversationId: string, id: string) => {
      if (id === "gone") return null;
      return id === "hint"
        ? { ...stored(id), notice: "agent_failed" }
        : stored(id, "visible");
    },
  );
  let prompt = "";
  answer.mockImplementation(async (request) => {
    prompt = request.prompt;
    return "ok";
  });

  await runner.run(jobOf({ contextMessageIds: ["hint", "gone", "ok"] }));

  expect(prompt).toContain("Name u1: visible");
  expect(
    prompt.split("\n").filter((line) => line.startsWith("Name")),
  ).toHaveLength(1);
});

it("leaves a hint when the agent is gone, no agent, or no member", async () => {
  const gone = setup({ accounts: new ConversationAccounts(new Map()) });
  expect(await gone.runner.run(jobOf())).toBeNull();
  expect(gone.setTargetState).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ state: "failed" }),
  );
  expect(mocks.record).toHaveBeenCalledWith(expect.anything(), "failed");

  const human = setup({ accounts: accountsOf(user("a1")) });
  expect(await human.runner.run(jobOf())).toBeNull();

  const outside = setup();
  outside.findForMember.mockResolvedValue(null);
  expect(await outside.runner.run(jobOf())).toBeNull();
  expect(mocks.post).not.toHaveBeenCalled();
});

it("tells the members that an inactive agent does not answer", async () => {
  const { runner, answer } = setup({
    accounts: accountsOf(user("a1", { isAgent: true, isActive: false })),
  });

  expect(await runner.run(jobOf())).toBeNull();

  expect(answer).not.toHaveBeenCalled();
  expect(postedReplies()).toHaveLength(1);
  expect(postedReplies()[0]?.notice).toBe("agent_inactive");
  expect(postedReplies()[0]?.text).toContain("A1");
});

it("does not answer a round of an agent at the chain pause", async () => {
  const isPaused = vi.fn(async () => true);
  const agentPerson = user("u1", { isAgent: true });
  const paused = setup({ extra: { guard: { isPaused } } });

  expect(await paused.runner.run(jobOf({ person: agentPerson }))).toBeNull();
  expect(isPaused).toHaveBeenCalledWith("c1");
  expect(paused.answer).not.toHaveBeenCalled();

  const unguarded = setup();
  expect(await unguarded.runner.run(jobOf({ person: agentPerson }))).toBe(
    REPLY,
  );
  const person = setup({ extra: { guard: { isPaused } } });
  expect(await person.runner.run(jobOf())).toBe(REPLY);
  expect(isPaused).toHaveBeenCalledTimes(1);
});

it("posts a hint for a failed answer and logs the cause", async () => {
  const { runner, answer } = setup();
  const live = liveSink();
  mocks.openLive.mockResolvedValue(live);
  const error = new Error("boom");
  answer.mockRejectedValue(error);

  expect(await runner.run(jobOf())).toBeNull();

  expect(postedReplies()).toEqual([
    expect.objectContaining({ notice: "agent_failed" }),
  ]);
  expect(live.finish).toHaveBeenCalledWith({
    messageId: null,
    state: "failed",
  });
  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentReplies",
    error,
  );
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      event: "conversation.agent_reply.refused",
      metadata: {
        sessionId: "c1",
        source: "conversation",
        agentId: "a1",
        kind: "mention",
        reason: "agent_failed",
        code: "general",
      },
    }),
  );
});

it("posts the matching hint for a refusal without logging an error", async () => {
  const { runner, answer } = setup();
  answer.mockRejectedValue(new AgentEmployeeError("unavailable"));

  await runner.run(jobOf());

  expect(postedReplies()[0]).toMatchObject({ notice: "agent_unavailable" });
  expect(logCaughtError).not.toHaveBeenCalled();
});

it("treats an empty answer as failed and shortens a long one", async () => {
  const { runner, answer } = setup();
  answer.mockResolvedValueOnce("   ");
  await runner.run(jobOf());
  expect(postedReplies()[0]).toMatchObject({ notice: "agent_failed" });

  answer.mockResolvedValueOnce(
    "y".repeat(CONVERSATION_TEXT_MAXIMUM_LENGTH + 5),
  );
  await runner.run(jobOf({ trigger: "t2" }));
  expect(Array.from(postedReplies()[1]?.text ?? "")).toHaveLength(
    CONVERSATION_TEXT_MAXIMUM_LENGTH,
  );
});

it("stops the running answer and says so", async () => {
  const { runner, answer } = setup();
  const live = liveSink();
  mocks.openLive.mockResolvedValue(live);
  answer.mockImplementation(
    (request) =>
      new Promise<string>((resolve, reject) => {
        request.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      }),
  );
  expect(runner.stop("c1", "a1")).toBe(false);

  const running = runner.run(jobOf());
  await vi.waitFor(() => {
    expect(runner.workingAgentIds("c1")).toEqual(["a1"]);
  });
  expect(runner.stop("c1", "a1")).toBe(true);
  expect(runner.stop("c1", "a1")).toBe(false);

  expect(await running).toBeNull();
  expect(postedReplies()[0]).toMatchObject({ notice: "agent_stopped" });
  expect(live.finish).toHaveBeenCalledWith({
    messageId: null,
    state: "stopped",
  });
  expect(runner.stop("c1", "a1")).toBe(false);
});

it("stores the answer a consuming agent hands over before it ends", async () => {
  const { runner, answer } = setup();
  const live = liveSink();
  mocks.openLive.mockResolvedValue(live);
  answer.mockImplementation(async (request) => {
    await request.consumeAnswer?.("consumed");
    return "consumed";
  });

  expect(await runner.run(jobOf())).toBe(REPLY);

  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(postedReplies()[0]).toMatchObject({ text: "consumed" });
  expect(live.finish).not.toHaveBeenCalled();
});

it("finishes the live answer as failed when nothing was stored", async () => {
  const { runner } = setup();
  const live = liveSink();
  mocks.openLive.mockResolvedValue(live);
  mocks.post.mockResolvedValue(null);

  expect(await runner.run(jobOf())).toBeNull();
  expect(live.finish).toHaveBeenCalledWith({
    messageId: null,
    state: "failed",
  });

  mocks.openLive.mockResolvedValue(undefined);
  expect(await runner.run(jobOf({ trigger: "t2" }))).toBeNull();
});

it("shows the queueing of the limits and its end", async () => {
  const { runner, answer } = setup();
  const live = liveSink();
  mocks.openLive.mockResolvedValue(live);
  let queued: ReadonlyMap<string, string> | undefined;
  answer.mockImplementation(async (request) => {
    request.onQueued?.();
    queued = runner.queuedMessages("c1");
    request.onAdmitted?.();
    return "ok";
  });

  await runner.run(jobOf());

  expect(queued).toEqual(new Map([["t1", "limit"]]));
  expect(runner.queuedMessages("c1")).toEqual(new Map());
  expect(mocks.record).toHaveBeenCalledWith(expect.anything(), "queued");
});

it("admits an answer without a live answer", async () => {
  const { runner, answer } = setup();
  answer.mockImplementation(async (request) => {
    request.onAdmitted?.();
    return "ok";
  });

  expect(await runner.run(jobOf())).toBe(REPLY);
});
