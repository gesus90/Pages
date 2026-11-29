import { describe, expect, it } from "vitest";

import {
  buildPicaMobileConversationPushMessage,
  type PicaMobileConversationPushInput,
} from "./PicaMobileConversationPushMessage";

function input(
  overrides: Partial<PicaMobileConversationPushInput> = {},
): PicaMobileConversationPushInput {
  return {
    token: "token",
    instanceId: "instance",
    accountId: "account",
    conversationId: "conv",
    messageId: "msg",
    createdAt: "2026-01-01T00:00:00.000Z",
    locale: "en",
    preview: "details",
    senderName: "Ada",
    groupName: null,
    isVoice: false,
    ttlSeconds: 60,
    ...overrides,
  };
}

describe("buildPicaMobileConversationPushMessage", () => {
  it("names the sender of a direct conversation with details", () => {
    expect(buildPicaMobileConversationPushMessage(input())).toEqual({
      token: "token",
      title: "Ada",
      body: "Message from Ada",
      data: {
        pica_v: "1",
        pica_type: "conversation_message",
        pica_instance: "instance",
        pica_account: "account",
        pica_conversation: "conv",
        pica_message: "msg",
        pica_at: "2026-01-01T00:00:00.000Z",
        tag: "conversation:conv",
      },
      channelId: "pica-conversation-messages",
      tag: "conversation:conv",
      ttlSeconds: 60,
    });
  });

  it("uses the group name and the voice text in German", () => {
    const message = buildPicaMobileConversationPushMessage(
      input({ locale: "de", groupName: "Team", isVoice: true }),
    );

    expect(message.title).toBe("Team");
    expect(message.body).toBe("Sprachnachricht von Ada");
    expect(
      buildPicaMobileConversationPushMessage(input({ locale: "de" })).body,
    ).toBe("Nachricht von Ada");
    expect(
      buildPicaMobileConversationPushMessage(input({ isVoice: true })).body,
    ).toBe("Voice message from Ada");
  });

  it("stays generic when hidden or when the sender is blank", () => {
    const hidden = buildPicaMobileConversationPushMessage(
      input({ preview: "hidden" }),
    );
    const blank = buildPicaMobileConversationPushMessage(
      input({ senderName: " \u0000\n " }),
    );

    expect(hidden.title).toBe("New message");
    expect(hidden.body).toBe("Unlock to view details.");
    expect(blank.title).toBe("New message");
  });

  it("collapses white space and shortens long names", () => {
    const message = buildPicaMobileConversationPushMessage(
      input({ senderName: `A  \n B`, groupName: "x".repeat(100) }),
    );

    expect(message.body).toBe("Message from A B");
    expect(message.title).toBe(`${"x".repeat(79)}…`);
  });
});
