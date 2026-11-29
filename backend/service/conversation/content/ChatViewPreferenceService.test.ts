import { expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import { ChatViewPreferenceService } from "./ChatViewPreferenceService";

import type { ChatViewPreferenceRepository } from "@/backend/database/repositories/conversation/ChatViewPreferenceRepository";
import type { User } from "@/definition/User";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const person = doubleOf<User>({ id: "u1" });
const moment = new Date("2026-01-02T03:04:05.000Z");

function create(): {
  service: ChatViewPreferenceService;
  repository: Record<string, ReturnType<typeof vi.fn>>;
} {
  const repository = {
    cardStates: vi.fn(() => Promise.resolve([])),
    splitWidth: vi.fn(() => Promise.resolve(480)),
    isListCollapsed: vi.fn(() => Promise.resolve(true)),
    lastChat: vi.fn(() => Promise.resolve(null)),
    readingPositions: vi.fn(() => Promise.resolve({})),
    setCardState: vi.fn(() => Promise.resolve()),
    setSplitWidth: vi.fn(() => Promise.resolve()),
    setListCollapsed: vi.fn(() => Promise.resolve()),
    setLastChat: vi.fn(() => Promise.resolve()),
    setReadingPosition: vi.fn(() => Promise.resolve()),
    clearReadingPosition: vi.fn(() => Promise.resolve()),
  };
  const service = new ChatViewPreferenceService(
    doubleOf<ChatViewPreferenceRepository>(repository),
    () => moment,
  );
  return { service, repository };
}

it("reads every preference of the person", async () => {
  const { service } = create();
  expect(await service.read(person)).toEqual({
    cardStates: [],
    splitWidth: 480,
    isListCollapsed: true,
    lastChat: null,
    readingPositions: {},
  });
});

it("uses the system clock by default", async () => {
  const repository = { setSplitWidth: vi.fn(() => Promise.resolve()) };
  const service = new ChatViewPreferenceService(
    doubleOf<ChatViewPreferenceRepository>(repository),
  );
  await service.setSplitWidth(person, 500);
  expect(repository.setSplitWidth).toHaveBeenCalledWith(
    "u1",
    500,
    expect.stringMatching(/^\d{4}-/u),
  );
});

it("stores a card state, a width and a list state", async () => {
  const { service, repository } = create();
  await service.setCardState(person, { cardKey: "files", state: "collapsed" });
  expect(repository.setCardState).toHaveBeenCalledWith(
    "u1",
    expect.objectContaining({ updatedAt: moment.toISOString() }),
  );
  await service.setSplitWidth(person, 400);
  expect(repository.setSplitWidth).toHaveBeenCalledWith(
    "u1",
    400,
    moment.toISOString(),
  );
  await service.setListCollapsed(person, "true");
  expect(repository.setListCollapsed).toHaveBeenCalledWith(
    "u1",
    true,
    moment.toISOString(),
  );
});

it("stores the last chat and the reading positions", async () => {
  const { service, repository } = create();
  await service.setLastChat(person, { kind: "group", id: "g1" });
  expect(repository.setLastChat).toHaveBeenCalledWith(
    "u1",
    { kind: "group", id: "g1" },
    moment.toISOString(),
  );
  await service.setReadingPosition(person, {
    chatKey: "group:g1",
    messageId: "m1",
  });
  expect(repository.setReadingPosition).toHaveBeenCalledWith("u1", {
    chatKey: "group:g1",
    messageId: "m1",
    updatedAt: moment.toISOString(),
  });
  await service.setReadingPosition(person, {
    chatKey: "group:g1",
    messageId: null,
  });
  expect(repository.clearReadingPosition).toHaveBeenCalledWith(
    "u1",
    "group:g1",
  );
});

it("refuses unusable input", async () => {
  const { service, repository } = create();
  await expect(
    service.setCardState(person, { cardKey: 1, state: 2 }),
  ).rejects.toBeInstanceOf(ConversationError);
  await expect(service.setSplitWidth(person, 10)).rejects.toBeInstanceOf(
    ConversationError,
  );
  await expect(service.setListCollapsed(person, "x")).rejects.toBeInstanceOf(
    ConversationError,
  );
  await expect(service.setLastChat(person, {})).rejects.toBeInstanceOf(
    ConversationError,
  );
  await expect(service.setReadingPosition(person, 3)).rejects.toBeInstanceOf(
    ConversationError,
  );
  expect(repository.setSplitWidth).not.toHaveBeenCalled();
});
