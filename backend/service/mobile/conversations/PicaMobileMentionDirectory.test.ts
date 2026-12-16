import { describe, expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import { readPicaMobileMentionDirectory } from "./PicaMobileMentionDirectory";

import type { User } from "@/definition/User";
import type { PicaMobileMentionSources } from "./PicaMobileMentionDirectory";

function stub<T>(value: unknown): T {
  return value as T;
}

const user = stub<User>({ id: "me" });

function account(id: string, kind: string, color?: string): unknown {
  return {
    id,
    name: id,
    username: id,
    kind,
    role: "role",
    avatarImageUrl: "/web-only",
    ...(color === undefined ? {} : { color }),
  };
}

describe("readPicaMobileMentionDirectory", () => {
  it("lists members and aliases with the agents they reach", async () => {
    const mentionsFor = vi.fn(() => ({
      selfId: "me",
      aliases: [],
      members: [
        account("me", "person"),
        account("bot", "agent", "red"),
        account("outside", "agent"),
      ],
    }));
    const sources = stub<PicaMobileMentionSources>({
      reader: {
        summary: async () => ({ members: [{ id: "me" }, { id: "bot" }] }),
      },
      directory: { read: async () => ({ mentionsFor }) },
    });

    const directory = await readPicaMobileMentionDirectory(sources, user, "c1");

    expect(mentionsFor).toHaveBeenCalledWith("me");
    expect(directory).toMatchObject({
      conversationId: "c1",
      selfId: "me",
      collective: { agentCount: 1 },
      aliases: [],
    });
    expect(directory.members).toEqual([
      expect.objectContaining({
        id: "me",
        color: null,
        isInConversation: true,
      }),
      expect.objectContaining({
        id: "bot",
        color: "red",
        isInConversation: true,
      }),
      expect.objectContaining({ id: "outside", isInConversation: false }),
    ]);
    expect(JSON.stringify(directory)).not.toContain("/web-only");
  });

  it("counts the agents of the conversation behind an alias", async () => {
    const sources = stub<PicaMobileMentionSources>({
      reader: { summary: async () => ({ members: [{ id: "bot" }] }) },
      directory: {
        read: async () => ({
          mentionsFor: () => ({
            selfId: "me",
            aliases: [{ name: "team-x", memberIds: ["bot", "outside"] }],
            members: [account("bot", "agent"), account("outside", "agent")],
          }),
        }),
      },
    });

    const directory = await readPicaMobileMentionDirectory(sources, user, "c1");

    expect(directory.aliases).toEqual([
      expect.objectContaining({ name: "team-x", agentCount: 1 }),
    ]);
  });

  it("reads no accounts for a conversation the account is not in", async () => {
    const read = vi.fn();
    const sources = stub<PicaMobileMentionSources>({
      reader: {
        summary: async () => {
          throw new ConversationError("not_found");
        },
      },
      directory: { read },
    });

    await expect(
      readPicaMobileMentionDirectory(sources, user, "c1"),
    ).rejects.toThrow(ConversationError);
    expect(read).not.toHaveBeenCalled();
  });
});
