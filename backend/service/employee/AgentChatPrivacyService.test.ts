import { expect, it, vi } from "vitest";

import { AgentChatPrivacyService } from "./AgentChatPrivacyService";

import type { Mock } from "vitest";
import type { EmployeeStore } from "@/backend/database/repositories/employee/EmployeeStore";
import type { User } from "@/definition/User";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const person = stub<User>({ id: "p1" });

interface Doubles {
  readonly service: AgentChatPrivacyService;
  readonly chats: Record<
    | "setDirectConfidential"
    | "conversationPeople"
    | "setConversationConfidential",
    Mock
  >;
  readonly ensure: Mock;
  readonly removeChat: Mock;
}

function setup(options: { agent?: unknown; people?: string[] } = {}): Doubles {
  const chats = {
    setDirectConfidential: vi.fn(async () => undefined),
    conversationPeople: vi.fn(async () => options.people ?? []),
    setConversationConfidential: vi.fn(async () => undefined),
  };
  const ensure = vi.fn(async () => undefined);
  const removeChat = vi.fn(async () => undefined);
  const store = {
    chats: () => chats,
    conversations: () => ({ ensure }),
    logbook: () => ({ removeChat }),
  } as unknown as EmployeeStore;
  const service = new AgentChatPrivacyService({
    store,
    users: {
      findById: vi.fn(async () => stub<User | null>(options.agent ?? null)),
    },
    createSessionId: () => "session-1",
  });
  return { service, chats, ensure, removeChat };
}

it("rejects a malformed request", async () => {
  const { service } = setup();

  await expect(service.setConfidential(person, {})).rejects.toMatchObject({
    code: "invalidInput",
  });
});

it("rejects an unknown agent and a human", async () => {
  await expect(
    setup().service.setConfidential(person, {
      agentId: "a1",
      isConfidential: "true",
    }),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(
    setup({ agent: { isAgent: false } }).service.setConfidential(person, {
      agentId: "a1",
      isConfidential: "true",
    }),
  ).rejects.toMatchObject({ code: "notFound" });
});

it("marks a direct chat and removes it from the logbook", async () => {
  const { service, chats, ensure, removeChat } = setup({
    agent: { isAgent: true },
  });

  await service.setConfidential(person, {
    agentId: "a1",
    isConfidential: "true",
  });

  expect(ensure).toHaveBeenCalledWith(
    { agentId: "a1", personId: "p1", purpose: "chat" },
    "session-1",
  );
  expect(chats.setDirectConfidential).toHaveBeenCalledWith("a1", "p1", true);
  expect(removeChat).toHaveBeenCalledWith({ kind: "direct", id: "p1" }, "a1");
});

it("clears the mark of a direct chat and keeps the logbook", async () => {
  const { service, chats, removeChat } = setup({ agent: { isAgent: true } });

  await service.setConfidential(person, {
    agentId: "a1",
    isConfidential: "false",
  });

  expect(chats.setDirectConfidential).toHaveBeenCalledWith("a1", "p1", false);
  expect(removeChat).not.toHaveBeenCalled();
});

it("refuses a conversation without the person", async () => {
  await expect(
    setup({ people: ["x"] }).service.setConfidential(person, {
      conversationId: "c1",
      isConfidential: "true",
    }),
  ).rejects.toMatchObject({ code: "notFound" });
});

it("marks a conversation and removes it from the logbook", async () => {
  const { service, chats, removeChat } = setup({ people: ["p1"] });

  await service.setConfidential(person, {
    conversationId: "c1",
    isConfidential: "true",
  });

  expect(chats.setConversationConfidential).toHaveBeenCalledWith("c1", true);
  expect(removeChat).toHaveBeenCalledWith({ kind: "group", id: "c1" }, null);
});

it("clears the mark of a conversation", async () => {
  const { service, chats, removeChat } = setup({ people: ["p1"] });

  await service.setConfidential(person, {
    conversationId: "c1",
    isConfidential: "false",
  });

  expect(chats.setConversationConfidential).toHaveBeenCalledWith("c1", false);
  expect(removeChat).not.toHaveBeenCalled();
});
