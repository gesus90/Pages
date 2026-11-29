import { expect, it, vi } from "vitest";

import { AgentChatError } from "@/backend/error/AgentChatError";
import { ConversationError } from "@/backend/error/ConversationError";
import {
  CONVERSATION_AGENT_CHAIN_MAXIMUM,
  CONVERSATION_AGENT_SEND_PREFIX,
} from "@/definition/Conversation";
import { ROLE } from "@/definition/Role";

import { ConversationAgentGuard } from "./ConversationAgentGuard";

import type { Mock } from "vitest";
import type { PagesEvent } from "@/backend/service/events/PagesEventPublisher";
import type { User } from "@/definition/User";
import type { ConversationAgentGuardDependencies } from "./ConversationAgentGuard";

const NOW = new Date("2026-01-01T12:00:00.000Z");

function userOf(isAgent: boolean): User {
  return {
    id: "u1",
    username: "u1",
    displayName: "U1",
    role: ROLE.EMPLOYEE,
    isActive: true,
    mustChangePassword: false,
    isAgent,
  };
}

interface GuardSetup {
  readonly guard: ConversationAgentGuard;
  readonly chat: ConversationAgentGuardDependencies["chat"];
  readonly oversight: ConversationAgentGuardDependencies["oversight"];
  readonly publish: Mock<(event: PagesEvent) => void>;
}

function setup(
  options: {
    readonly chainLength?: number;
    readonly limit?: number;
    readonly sent?: number;
    readonly isMember?: boolean;
    readonly canOversee?: boolean;
    readonly hasClock?: boolean;
  } = {},
): GuardSetup {
  const chat = {
    chainLength: vi.fn(() => Promise.resolve(options.chainLength ?? 0)),
    release: vi.fn(() => Promise.resolve()),
    sentSince: vi.fn(() => Promise.resolve(options.sent ?? 0)),
  };
  const members = {
    isMember: vi.fn(() => Promise.resolve(options.isMember ?? false)),
  };
  const oversight = {
    canOversee: vi.fn(() => Promise.resolve(options.canOversee ?? false)),
  };
  const publish = vi.fn<(event: PagesEvent) => void>();
  const dependencies: ConversationAgentGuardDependencies = {
    chat,
    settings: {
      read: vi.fn(() =>
        Promise.resolve({
          hourlyMessageLimit: options.limit ?? 5,
          scheduledTaskLimit: 1,
          revision: 1,
        }),
      ),
    },
    members,
    oversight,
    publisher: { publish },
    ...(options.hasClock === false ? {} : { now: () => NOW }),
  };
  return {
    guard: new ConversationAgentGuard(dependencies),
    chat,
    oversight,
    publish,
  };
}

it("reports a conversation paused at the chain maximum", async () => {
  const paused = setup({ chainLength: CONVERSATION_AGENT_CHAIN_MAXIMUM });
  const running = setup({ chainLength: CONVERSATION_AGENT_CHAIN_MAXIMUM - 1 });

  await expect(paused.guard.isPaused("c1")).resolves.toBe(true);
  await expect(running.guard.isPaused("c1")).resolves.toBe(false);
});

it("refuses a message into a paused conversation only", async () => {
  await expect(
    setup({
      chainLength: CONVERSATION_AGENT_CHAIN_MAXIMUM,
    }).guard.requireRunning("c1"),
  ).rejects.toMatchObject({ code: "conversation_paused" });
  await expect(setup().guard.requireRunning("c1")).resolves.toBeUndefined();
});

it("counts the sends of the last hour against the limit", async () => {
  const { guard, chat } = setup({ sent: 2, limit: 3 });

  await expect(guard.requireQuota("agent")).resolves.toBeUndefined();
  expect(chat.sentSince).toHaveBeenCalledWith(
    "agent",
    "2026-01-01T11:00:00.000Z",
    CONVERSATION_AGENT_SEND_PREFIX,
  );
});

it("refuses a send at the hourly limit", async () => {
  const error = await setup({ sent: 3, limit: 3 })
    .guard.requireQuota("agent")
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(AgentChatError);
  expect(error).toMatchObject({
    code: "rate_limited",
    details: { limitPerHour: 3, sentInTheLastHour: 3 },
  });
});

it("uses the real clock without a test clock", async () => {
  const { guard, chat } = setup({ hasClock: false });

  await guard.requireQuota("agent");

  expect(chat.sentSince).toHaveBeenCalledTimes(1);
});

it("refuses an agent that resumes a conversation", async () => {
  await expect(setup().guard.resume(userOf(true), "c1")).rejects.toMatchObject({
    code: "forbidden",
  });
});

it("hides the conversation from a person who may not resume it", async () => {
  const error = await setup()
    .guard.resume(userOf(false), "c1")
    .catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(ConversationError);
  expect(error).toMatchObject({ code: "not_found" });
});

it("lets a member resume and publishes the change", async () => {
  const { guard, chat, oversight, publish } = setup({ isMember: true });
  const event = { type: "conversation.changed", id: "c1" };

  await guard.resume(userOf(false), "c1");

  expect(oversight.canOversee).not.toHaveBeenCalled();
  expect(chat.release).toHaveBeenCalledWith("c1", event);
  expect(publish).toHaveBeenCalledWith(event);
});

it("lets an overseer who is no member resume", async () => {
  const { guard, chat } = setup({ canOversee: true });

  await guard.resume(userOf(false), "c1");

  expect(chat.release).toHaveBeenCalledTimes(1);
});
