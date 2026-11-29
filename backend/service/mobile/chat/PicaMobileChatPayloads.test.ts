import { describe, expect, it } from "vitest";

import { ChatError } from "@/backend/error/ChatErrors";

import {
  toPicaMobileChatJob,
  toPicaMobileChatSessions,
  toPicaMobileChatView,
} from "./PicaMobileChatPayloads";

import type {
  ChatAttachment,
  ChatMessage,
  ChatSession,
  ChatSessionView,
} from "@/definition/Chat";
import type { ChatJobEntry, ChatJobUpdate } from "@/definition/ChatJob";
import type { PicaMobileChatJobPayload } from "@/definition/PicaMobileProtocol";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function attachment(overrides: Record<string, unknown> = {}): ChatAttachment {
  return stub<ChatAttachment>({
    id: "a",
    fileName: "f.txt",
    contentType: "text/plain",
    size: 1,
    origin: "user",
    ...overrides,
  });
}

function message(
  id: string,
  content = "hi",
  overrides: Record<string, unknown> = {},
): ChatMessage {
  return stub<ChatMessage>({
    id,
    role: "user",
    content,
    createdAt: "2026-01-01T00:00:00Z",
    attachments: [],
    ...overrides,
  });
}

const session = stub<ChatSession>({
  id: "s",
  createdAt: "c",
  lastMessageAt: "l",
  preview: "p",
});

function view(
  messages: readonly ChatMessage[],
  overrides: Record<string, unknown> = {},
): ChatSessionView {
  return stub<ChatSessionView>({
    session,
    messages,
    pending: [],
    activity: null,
    ...overrides,
  });
}

describe("toPicaMobileChatView", () => {
  it("maps messages, attachments, job, steers and the limit", () => {
    const payload = toPicaMobileChatView(
      view(
        [
          message("m1", "hi", {
            isStopped: true,
            attachments: [attachment({ origin: "assistant" }), attachment()],
          }),
          message("m2"),
        ],
        {
          pending: [attachment()],
          attachmentLimitBytes: 5,
          activity: {
            job: { id: "j", state: "running", errorCode: null },
            steers: [{ messageId: "m", status: "queued", jobId: "j" }],
          },
        },
      ),
    );
    expect(payload.job).toEqual({ id: "j", state: "running", errorCode: null });
    expect(payload.steers).toEqual([{ messageId: "m", status: "queued" }]);
    expect(payload).toMatchObject({ attachmentLimitBytes: 5, hasOlder: false });
    expect(payload.messages[0]).toMatchObject({ isStopped: true });
    expect(payload.messages[0]?.attachments[0]).toHaveProperty("origin");
    expect(payload.messages[0]?.attachments[1]).not.toHaveProperty("origin");
    expect(payload.messages[1]).not.toHaveProperty("isStopped");
  });

  it("returns a view without activity", () => {
    const payload = toPicaMobileChatView(view([]));
    expect(payload).toMatchObject({ job: null, steers: [], messages: [] });
    expect(payload).not.toHaveProperty("attachmentLimitBytes");
  });

  it("pages by thirty messages and before a message", () => {
    const messages = Array.from({ length: 31 }, (_, index) =>
      message(`m${index}`),
    );
    const newest = toPicaMobileChatView(view(messages));
    expect(newest.messages).toHaveLength(30);
    expect(newest.hasOlder).toBe(true);
    const older = toPicaMobileChatView(view(messages), "m1");
    expect(older.messages.map((entry) => entry.id)).toEqual(["m0"]);
    expect(older.hasOlder).toBe(false);
  });

  it("refuses an unknown before message", () => {
    expect(() => toPicaMobileChatView(view([message("m")]), "x")).toThrow(
      ChatError,
    );
  });

  it("keeps older messages for the next page when the size is exceeded", () => {
    const big = message("big", "x".repeat(399_000));
    const payload = toPicaMobileChatView(
      view([message("old", "y".repeat(399_000)), big, message("new")]),
    );
    expect(payload.messages.map((entry) => entry.id)).toEqual(["big", "new"]);
    expect(payload.hasOlder).toBe(true);
  });

  it("shortens a single oversized message", () => {
    const payload = toPicaMobileChatView(
      view([message("a", "x".repeat(500_000))]),
    );
    expect(payload.messages[0]).toMatchObject({ isCut: true });
    expect(payload.messages[0]?.content).toHaveLength(400_000);
  });

  it("shortens by the encoded length of escaped characters", () => {
    const payload = toPicaMobileChatView(
      view([message("a", '"'.repeat(300_000))]),
    );
    const content = payload.messages[0]?.content ?? "";
    expect(content.length).toBeGreaterThan(0);
    expect(content.length).toBeLessThan(300_000);
    expect(payload.messages[0]).toMatchObject({ isCut: true });
  });

  it("never ends a cut message in half a surrogate pair", () => {
    const payload = toPicaMobileChatView(
      view([message("a", `a${"😀".repeat(250_000)}`)]),
    );
    const content = payload.messages[0]?.content ?? "";
    expect(content).toHaveLength(399_999);
    expect(/[\uD800-\uDBFF]$/u.test(content)).toBe(false);
  });

  it("empties the content when the rest of the message leaves no room", () => {
    const payload = toPicaMobileChatView(
      view([
        message("a", "text", {
          attachments: [attachment({ fileName: "n".repeat(600_000) })],
        }),
      ]),
    );
    expect(payload.messages[0]).toMatchObject({ content: "", isCut: true });
  });
});

describe("toPicaMobileChatSessions", () => {
  it("lists at most 200 sessions with shortened previews", () => {
    const sessions = Array.from({ length: 201 }, (_, index) =>
      stub<ChatSession>({
        id: `s${index}`,
        lastMessageAt: "l",
        preview: "😀".repeat(150),
      }),
    );
    const payload = toPicaMobileChatSessions(sessions);
    expect(payload.sessions).toHaveLength(200);
    expect(Array.from(payload.sessions[0]?.preview ?? "")).toHaveLength(120);
  });
});

function journalEntry(
  sequence: number,
  event: Record<string, unknown>,
): ChatJobEntry {
  return stub<ChatJobEntry>({ sequence, event });
}

function update(
  events: readonly ChatJobEntry[],
  overrides: Record<string, unknown> = {},
): ChatJobUpdate {
  return stub<ChatJobUpdate>({
    job: { id: "j", state: "running", errorCode: null },
    events,
    cursor: 99,
    hasMore: false,
    ...overrides,
  });
}

function eventsOf(
  payload: PicaMobileChatJobPayload,
): Extract<PicaMobileChatJobPayload, { events: unknown }>["events"] {
  return "events" in payload ? payload.events : [];
}

describe("toPicaMobileChatJob", () => {
  it("answers without a job", () => {
    expect(toPicaMobileChatJob(null)).toEqual({ jobId: null });
  });

  it("transfers the five kinds and skips the others", () => {
    const payload = toPicaMobileChatJob(
      update([
        journalEntry(1, { kind: "phase" }),
        journalEntry(2, {
          kind: "turn",
          turn: 1,
          origin: "user",
          startedAt: "t",
        }),
        journalEntry(3, { kind: "turn", turn: 2, origin: "user" }),
        journalEntry(4, { kind: "text", turn: 1, isReset: false, delta: "d" }),
        journalEntry(5, { kind: "steer", messageId: "m", status: "queued" }),
        journalEntry(6, { kind: "answer", turn: 1, messageId: "m" }),
        journalEntry(7, { kind: "end", state: "done", errorCode: null }),
        journalEntry(8, { kind: "session" }),
        journalEntry(9, { kind: "tool" }),
        journalEntry(10, { kind: "usage" }),
        journalEntry(11, { kind: "compaction" }),
        journalEntry(12, { kind: "capabilities" }),
      ]),
    );
    expect(payload).toMatchObject({
      jobId: "j",
      state: "running",
      cursor: 99,
      hasMore: false,
    });
    expect(eventsOf(payload).map((item) => item.sequence)).toEqual([
      2, 3, 4, 5, 6, 7,
    ]);
    expect(eventsOf(payload)[0]?.event).toHaveProperty("startedAt", "t");
    expect(eventsOf(payload)[1]?.event).not.toHaveProperty("startedAt");
  });

  it("cuts the page when the entries exceed the size", () => {
    const text = (sequence: number): ChatJobEntry =>
      journalEntry(sequence, {
        kind: "text",
        turn: 1,
        isReset: false,
        delta: "x".repeat(150_000),
      });
    const payload = toPicaMobileChatJob(update([text(1), text(2), text(3)]));
    expect(payload).toMatchObject({ cursor: 1, hasMore: true });
    expect(eventsOf(payload)).toHaveLength(1);
  });

  it("keeps the reported hasMore when nothing is cut", () => {
    const payload = toPicaMobileChatJob(
      update([journalEntry(1, { kind: "phase" })], { hasMore: true }),
    );
    expect(payload).toMatchObject({ hasMore: true, cursor: 99, events: [] });
  });
});
