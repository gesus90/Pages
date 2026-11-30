import { beforeEach, describe, expect, it, vi } from "vitest";

import { ChatError } from "@/backend/error/ChatErrors";
import { ROLE } from "@/definition/Role";

import { AgentChatSessionOperationService } from "./AgentChatSessionOperationService";

import type { ChatSessionService } from "@/backend/service/chat/ChatSessionService";
import type { UserService } from "@/backend/service/UserService";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const SESSION_ID = "alpha-beta-gamma-delta-omega";
const IDENTITY: AgentIdentity = {
  userId: "u1",
  isAdmin: false,
  permissions: ["write"],
};
const ACTIVE: User = {
  id: "u1",
  username: "user",
  displayName: "User",
  role: ROLE.EMPLOYEE,
  isActive: true,
  mustChangePassword: false,
};

const list = vi.fn<ChatSessionService["list"]>();
const removeSelected = vi.fn<ChatSessionService["removeSelected"]>();
const getById = vi.fn<UserService["getById"]>();

const service = new AgentChatSessionOperationService({
  sessions: { list, removeSelected },
  users: { getById },
});

const DELETE = {
  sessionIds: [SESSION_ID],
  expectedCount: 1,
  confirmation: "yes",
};

beforeEach(() => {
  vi.resetAllMocks();
  getById.mockResolvedValue(ACTIVE);
  list.mockResolvedValue([]);
  removeSelected.mockResolvedValue({
    deleted: [SESSION_ID],
    failed: [],
    cleanupFailed: [],
  });
});

describe("handle", () => {
  it("ignores operations of other adapters", async () => {
    await expect(service.handle(IDENTITY, "other", {})).resolves.toBeNull();
    expect(getById).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...ACTIVE, isActive: false },
    { ...ACTIVE, mustChangePassword: true },
  ])("refuses an account that may not act", async (account) => {
    getById.mockResolvedValue(account);
    await expect(
      service.handle(IDENTITY, "chat.sessions.list", undefined),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lists the own sessions with their number", async () => {
    list.mockResolvedValue([
      {
        id: SESSION_ID,
        createdAt: "a",
        lastMessageAt: "b",
        preview: "",
      },
    ]);
    await expect(
      service.handle(IDENTITY, "chat.sessions.list", undefined),
    ).resolves.toMatchObject({ apiVersion: "1", result: { total: 1 } });
  });

  it.each(["text", null, ["x"], { extra: 1 }])(
    "rejects invalid list parameters",
    async (input) => {
      await expect(
        service.handle(IDENTITY, "chat.sessions.list", input),
      ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    },
  );

  it("accepts empty list parameters", async () => {
    await expect(
      service.handle(IDENTITY, "chat.sessions.list", {}),
    ).resolves.not.toBeNull();
  });
});

describe("delete", () => {
  it("deletes the exactly counted selection", async () => {
    await expect(
      service.handle(IDENTITY, "chat.sessions.delete", DELETE),
    ).resolves.toMatchObject({ result: { deleted: [SESSION_ID] } });
    expect(removeSelected).toHaveBeenCalledWith(ACTIVE, [SESSION_ID]);
  });

  it.each([
    { ...DELETE, expectedCount: 2 },
    { ...DELETE, sessionIds: [] },
    { ...DELETE, other: true },
  ])("rejects an invalid selection", async (input) => {
    await expect(
      service.handle(IDENTITY, "chat.sessions.delete", input),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(removeSelected).not.toHaveBeenCalled();
  });

  it("reports a missing session as not found", async () => {
    removeSelected.mockRejectedValue(new ChatError("sessionMissing"));
    await expect(
      service.handle(IDENTITY, "chat.sessions.delete", DELETE),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("reports another chat failure as invalid", async () => {
    removeSelected.mockRejectedValue(new ChatError("invalidInput"));
    await expect(
      service.handle(IDENTITY, "chat.sessions.delete", DELETE),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("passes an unexpected failure through", async () => {
    const failure = new Error("database");
    removeSelected.mockRejectedValue(failure);
    await expect(
      service.handle(IDENTITY, "chat.sessions.delete", DELETE),
    ).rejects.toBe(failure);
  });
});
