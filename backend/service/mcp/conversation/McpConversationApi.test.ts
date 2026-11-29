import { expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";
import { ROLE } from "@/definition/Role";

import { McpConversationApi } from "./McpConversationApi";

import type { UserCredentials } from "@/backend/database/repositories/UserRepository";
import type { ConversationReplySettingsView } from "@/definition/ConversationDecision";
import type { User } from "@/definition/User";

const account: User = {
  id: "user-1",
  username: "ada",
  displayName: "Ada",
  role: ROLE.EMPLOYEE,
  isActive: true,
  mustChangePassword: false,
};

const rules = {
  answerThreshold: 60,
  responsibilityThreshold: 50,
  secondThreshold: 40,
  maximumResponders: 2,
};

function view(
  overrides: Partial<ConversationReplySettingsView> = {},
): ConversationReplySettingsView {
  return {
    conversationId: "conv-1",
    mode: "decision",
    rules,
    automaticRepliesPerOrigin: 3,
    defaults: rules,
    isDefault: true,
    canManage: true,
    decisionModel: { status: "ready", name: "model" },
    hint: null,
    ...overrides,
  };
}

function fixture(
  current: ConversationReplySettingsView,
  found: UserCredentials | null = { user: account, passwordHash: "hash" },
): {
  api: McpConversationApi;
  read: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
} {
  const read = vi.fn(async () => current);
  const save = vi.fn(async () => current);
  const api = new McpConversationApi(
    { read, save },
    {
      devices: {
        authenticate: async () => ({
          apiVersion: "1",
          deviceId: "device",
          deviceName: "Laptop",
          pairedAt: 1,
          account: { displayName: "Ada", username: "ada" },
        }),
      },
      accounts: { findCredentialsByUsername: async () => found },
    },
  );
  return { api, read, save };
}

it("authenticates an active account", async () => {
  await expect(fixture(view()).api.authenticate("Bearer t")).resolves.toBe(
    account,
  );
});

it.each([
  null,
  { user: { ...account, isActive: false }, passwordHash: "hash" },
])("refuses a missing or deactivated account", async (found) => {
  await expect(
    fixture(view(), found).api.authenticate("Bearer t"),
  ).rejects.toBeInstanceOf(ConversationError);
});

it("reads the settings through the service", async () => {
  const { api, read } = fixture(view());
  await api.read(account, "conv-1");
  expect(read).toHaveBeenCalledWith(account, "conv-1");
});

it("refuses an identifier that is no conversation id", async () => {
  await expect(
    fixture(view()).api.set(account, "bad id!", {}),
  ).rejects.toBeInstanceOf(ConversationError);
});

it("keeps the defaults when nothing about the rules changes", async () => {
  const { api, save } = fixture(view());
  await api.set(account, "conv-1", {});
  expect(save).toHaveBeenCalledWith(account, {
    conversationId: "conv-1",
    mode: "decision",
    rules: null,
    automaticRepliesPerOrigin: 3,
  });
});

it("keeps the own rules of a group when nothing about them changes", async () => {
  const own = { ...rules, maximumResponders: 1 };
  const { api, save } = fixture(view({ isDefault: false, rules: own }));
  await api.set(account, "conv-1", { mode: "mentions" });
  expect(save).toHaveBeenCalledWith(account, {
    conversationId: "conv-1",
    mode: "mentions",
    rules: own,
    automaticRepliesPerOrigin: 3,
  });
});

it("follows the defaults again on request", async () => {
  const { api, save } = fixture(view({ isDefault: false }));
  await api.set(account, "conv-1", {
    useDefaults: true,
    automaticRepliesPerOrigin: 5,
  });
  expect(save).toHaveBeenCalledWith(account, {
    conversationId: "conv-1",
    mode: "decision",
    rules: null,
    automaticRepliesPerOrigin: 5,
  });
});

it("merges changed rule values with the current ones", async () => {
  const { api, save } = fixture(view());
  await api.set(account, "conv-1", { answerThreshold: 80 });
  expect(save).toHaveBeenCalledWith(account, {
    conversationId: "conv-1",
    mode: "decision",
    rules: { ...rules, answerThreshold: 80 },
    automaticRepliesPerOrigin: 3,
  });
});
