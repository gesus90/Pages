import { expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";
import {
  CONVERSATION_NAME_MAXIMUM_LENGTH,
  CONVERSATION_TEXT_MAXIMUM_LENGTH,
} from "@/definition/Conversation";

import { ConversationAccounts } from "./ConversationDirectory";
import {
  conversationChangedEvent,
  readConversationGroupName,
  readMessageAttachmentIds,
  readMessageText,
  transcribeConversationVoice,
} from "./ConversationServiceHelpers";

import type { StoredConversationMessage } from "@/backend/database/repositories/conversation/ConversationMessageRepository";
import type { ConversationMessage } from "@/definition/Conversation";
import type { ConversationServiceDependencies } from "./ConversationService";
import type { MockedObject } from "vitest";
import type {
  ConversationTranscriptionInput,
  ConversationTranscriptionOutcome,
} from "./ConversationTranscriber";

function codeOf(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error instanceof ConversationError ? error.code : error;
  }
  return "no error";
}

it("builds the change event of a conversation", () => {
  expect(conversationChangedEvent("c1")).toEqual({
    type: "conversation.changed",
    id: "c1",
  });
});

it("reads attachment ids", () => {
  expect(readMessageAttachmentIds(undefined)).toEqual([]);
  expect(readMessageAttachmentIds(null)).toEqual([]);
  expect(readMessageAttachmentIds(["a", "b-1"])).toEqual(["a", "b-1"]);
  expect(codeOf(() => readMessageAttachmentIds(["a", "a"]))).toBe("invalid");
  expect(codeOf(() => readMessageAttachmentIds("a"))).toBe("invalid");
});

it("reads and checks message texts", () => {
  expect(readMessageText("  hi  ", false)).toBe("hi");
  expect(readMessageText("   ", true)).toBe("");
  expect(codeOf(() => readMessageText(5, true))).toBe("invalid");
  expect(codeOf(() => readMessageText("  ", false))).toBe("invalid");
  expect(
    readMessageText("😀".repeat(CONVERSATION_TEXT_MAXIMUM_LENGTH), false),
  ).toHaveLength(CONVERSATION_TEXT_MAXIMUM_LENGTH * 2);
  expect(
    codeOf(() =>
      readMessageText("a".repeat(CONVERSATION_TEXT_MAXIMUM_LENGTH + 1), false),
    ),
  ).toBe("too_long");
});

it("checks group names", () => {
  expect(readConversationGroupName("  Team ")).toBe("Team");
  expect(codeOf(() => readConversationGroupName(null))).toBe("invalid");
  expect(codeOf(() => readConversationGroupName(undefined))).toBe("invalid");
  expect(codeOf(() => readConversationGroupName("  "))).toBe("invalid");
  expect(
    codeOf(() =>
      readConversationGroupName(
        "n".repeat(CONVERSATION_NAME_MAXIMUM_LENGTH + 1),
      ),
    ),
  ).toBe("invalid");
  expect(
    readConversationGroupName("n".repeat(CONVERSATION_NAME_MAXIMUM_LENGTH)),
  ).toHaveLength(CONVERSATION_NAME_MAXIMUM_LENGTH);
});

const VOICE_MESSAGE: StoredConversationMessage = {
  id: "m1",
  sequence: 1,
  conversationId: "c1",
  senderId: "u1",
  clientMessageId: "k1",
  text: "",
  mentions: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  notice: null,
  voice: {
    storageName: "s1",
    mimeType: "audio/wav",
    sizeBytes: 9,
    durationMs: 100,
    transcriptionState: "pending",
  },
};

const SENT: ConversationMessage = {
  id: "m1",
  conversationId: "c1",
  clientMessageId: "k1",
  sender: { id: "u1", kind: "human", name: "Ada", color: null },
  text: "text",
  createdAt: VOICE_MESSAGE.createdAt,
  mentions: [],
  attachments: [],
  links: [],
};

type Dependencies = Pick<
  ConversationServiceDependencies,
  "transcriber" | "files" | "directory" | "messages" | "reader"
>;

type Mocks = {
  readonly [Name in keyof Dependencies]: MockedObject<Dependencies[Name]>;
};

interface Setup {
  readonly mocks: Mocks;
  readonly accounts: ConversationAccounts;
}

function setup(
  outcome: ConversationTranscriptionOutcome,
  updated: StoredConversationMessage | null,
  described: ConversationMessage[],
): Setup {
  const accounts = new ConversationAccounts(new Map());
  const mocks = {
    transcriber: {
      transcribe: vi.fn((input: ConversationTranscriptionInput) => {
        input.open();
        return Promise.resolve(outcome);
      }),
    },
    files: { open: vi.fn() },
    directory: { read: vi.fn(() => Promise.resolve(accounts)) },
    messages: { completeTranscription: vi.fn(() => Promise.resolve(updated)) },
    reader: { messages: vi.fn(() => Promise.resolve(described)) },
  } as unknown as Mocks;
  return { mocks, accounts };
}

it("does nothing for a message without audio", async () => {
  const { mocks } = setup({ ok: false }, null, []);
  const announce = vi.fn();
  await transcribeConversationVoice(
    mocks,
    { ...VOICE_MESSAGE, voice: null },
    [],
    announce,
  );
  expect(mocks.transcriber.transcribe).not.toHaveBeenCalled();
  expect(announce).not.toHaveBeenCalled();
});

it("stores the recognized text and announces the updated message", async () => {
  const { mocks, accounts } = setup(
    { ok: true, text: "  recognized  " },
    VOICE_MESSAGE,
    [SENT],
  );
  const announce = vi.fn();
  await transcribeConversationVoice(
    mocks,
    VOICE_MESSAGE,
    ["u1", "u2"],
    announce,
  );
  expect(mocks.files.open).toHaveBeenCalledWith("s1");
  expect(mocks.messages.completeTranscription).toHaveBeenCalledWith(
    "m1",
    { state: "done", text: "recognized", mentions: [] },
    { type: "conversation.changed", id: "c1" },
  );
  expect(mocks.reader.messages).toHaveBeenCalledWith([VOICE_MESSAGE], accounts);
  expect(announce).toHaveBeenCalledWith(SENT);
});

it("cuts the recognized text to the limit", async () => {
  const text = "a".repeat(CONVERSATION_TEXT_MAXIMUM_LENGTH + 5);
  const { mocks } = setup({ ok: true, text }, null, []);
  await transcribeConversationVoice(mocks, VOICE_MESSAGE, [], vi.fn());
  const [, completion] = mocks.messages.completeTranscription.mock
    .calls[0] as unknown as [string, { text: string }];
  expect(completion.text).toHaveLength(CONVERSATION_TEXT_MAXIMUM_LENGTH);
});

it("records a failed recognition and announces nothing when the update or the read is empty", async () => {
  const failed = setup({ ok: false }, VOICE_MESSAGE, []);
  const announce = vi.fn();
  await transcribeConversationVoice(failed.mocks, VOICE_MESSAGE, [], announce);
  expect(failed.mocks.messages.completeTranscription).toHaveBeenCalledWith(
    "m1",
    { state: "failed", text: "", mentions: [] },
    expect.anything(),
  );
  const missing = setup({ ok: false }, null, [SENT]);
  await transcribeConversationVoice(missing.mocks, VOICE_MESSAGE, [], announce);
  expect(missing.mocks.reader.messages).not.toHaveBeenCalled();
  expect(announce).not.toHaveBeenCalled();
});
