import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CONVERSATION_VOICE_MAXIMUM_BYTES } from "@/definition/Conversation";
import { PICA_MOBILE_MAXIMUM_VOICE_CHUNK_BYTES } from "@/definition/PicaMobileConversations";

import { PicaMobileVoiceUploads } from "./PicaMobileVoiceUploads";

import type { Mock } from "vitest";
import type { PicaMobilePlansHost } from "../plans/PicaMobilePlansHandler";
import type {
  PicaMobileConversationOutcome,
  PicaMobileConversationsProvider,
  PicaMobileVoiceStartOutcome,
} from "./PicaMobileConversationsProvider";
import type { PicaMobileVoiceMessage } from "./PicaMobileVoiceUploads";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const session = { userId: "user", sessionToken: "token" };

function stub<T>(value: unknown): T {
  return value as T;
}

interface Sink {
  write: Mock<(chunk: Buffer) => void>;
  finish: Mock<() => Promise<PicaMobileConversationOutcome>>;
  cancel: Mock<() => void>;
}

function sink(outcome?: PicaMobileConversationOutcome): Sink {
  return {
    write: vi.fn(),
    finish: vi.fn(async () => outcome ?? { kind: "sessionEnded" }),
    cancel: vi.fn(),
  };
}

interface Setup {
  readonly uploads: PicaMobileVoiceUploads;
  readonly host: Record<keyof PicaMobilePlansHost, ReturnType<typeof vi.fn>>;
  readonly beginVoice: ReturnType<typeof vi.fn>;
  readonly sent: () => { type: string; payload: { code?: string } }[];
}

function setup(start: PicaMobileVoiceStartOutcome, isOpen = true): Setup {
  const host = {
    session: vi.fn(() => session),
    isOpen: vi.fn(() => isOpen),
    send: vi.fn<(frame: string) => boolean>(() => true),
    reject: vi.fn(),
    rejectUnauthenticated: vi.fn(),
    acknowledge: vi.fn(),
    endSession: vi.fn(),
    reportFailure: vi.fn(),
    enqueue: vi.fn(),
  };
  const beginVoice = vi.fn(async () => start);
  const uploads = new PicaMobileVoiceUploads(
    stub<PicaMobileConversationsProvider>({ beginVoice }),
    stub<PicaMobilePlansHost>(host),
    "connection",
  );

  return {
    uploads,
    host,
    beginVoice,
    sent: () =>
      host.send.mock.calls.map(([frame]) => JSON.parse(String(frame))),
  };
}

function begin(id = "v1", requestId = "r1"): PicaMobileVoiceMessage {
  return stub<PicaMobileVoiceMessage>({
    type: "voice_start",
    requestId,
    payload: { id },
  });
}

function chunk(index: number, bytes = 4, id = "v1"): PicaMobileVoiceMessage {
  return stub<PicaMobileVoiceMessage>({
    type: "voice_chunk",
    requestId: `c${index}`,
    payload: {
      id,
      index,
      data: Buffer.alloc(bytes, 1).toString("base64"),
    },
  });
}

function finish(chunkCount: number, id = "v1"): PicaMobileVoiceMessage {
  return stub<PicaMobileVoiceMessage>({
    type: "voice_finish",
    requestId: "f1",
    payload: { id, chunkCount },
  });
}

function cancel(id = "v1"): PicaMobileVoiceMessage {
  return stub<PicaMobileVoiceMessage>({
    type: "voice_cancel",
    requestId: "x1",
    payload: { id },
  });
}

function started(): { setup: Setup; sink: Sink } {
  const voice = sink({
    kind: "answer",
    answer: stub({ type: "conversation_message", payload: {} }),
  });

  return {
    setup: setup({ kind: "started", sink: voice }),
    sink: voice,
  };
}

function codes(held: Setup): (string | undefined)[] {
  return held.sent().map((frame) => frame.payload.code);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PicaMobileVoiceUploads start", () => {
  it("starts an upload and acknowledges it", async () => {
    const { setup: held } = started();

    await held.uploads.handle(begin(), session);

    expect(held.host.acknowledge).toHaveBeenCalledTimes(1);
    expect(held.beginVoice).toHaveBeenCalledWith(
      { session, originId: "connection" },
      { id: "v1" },
    );
  });

  it("refuses a duplicate ID and a third parallel upload", async () => {
    const { setup: held } = started();

    await held.uploads.handle(begin("a"), session);
    await held.uploads.handle(begin("b"), session);
    await held.uploads.handle(begin("c"), session);
    await held.uploads.handle(begin("b"), session);

    expect(codes(held)).toEqual(["invalid", "invalid"]);
  });

  it("ends the connection when the session ended", async () => {
    const held = setup({ kind: "sessionEnded" });

    await held.uploads.handle(begin(), session);

    expect(held.host.endSession).toHaveBeenCalledWith("r1");
  });

  it("repeats a failure code at the finish", async () => {
    const held = setup({ kind: "failed", code: "forbidden" });

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(chunk(0), session);
    await held.uploads.handle(finish(1), session);
    await held.uploads.handle(finish(1), session);

    expect(codes(held)).toEqual(["forbidden", "forbidden", "not_found"]);
  });

  it("cancels the store when the connection closed meanwhile", async () => {
    const voice = sink();
    const held = setup({ kind: "started", sink: voice }, false);

    await held.uploads.handle(begin(), session);

    expect(voice.cancel).toHaveBeenCalled();
    expect(held.host.acknowledge).not.toHaveBeenCalled();
  });

  it("forgets the oldest refusal beyond the memory", async () => {
    const held = setup({ kind: "failed", code: "invalid" });

    for (let count = 0; count < 34; count += 1)
      await held.uploads.handle(begin(`u${count}`), session);
    held.host.send.mockClear();
    await held.uploads.handle(chunk(0, 4, "u0"), session);
    await held.uploads.handle(chunk(0, 4, "u33"), session);

    expect(codes(held)).toEqual(["not_found"]);
  });
});

describe("PicaMobileVoiceUploads chunks", () => {
  it("writes ordered chunks to the store", async () => {
    const { setup: held, sink: voice } = started();

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(chunk(0), session);
    await held.uploads.handle(chunk(1), session);

    expect(voice.write).toHaveBeenCalledTimes(2);
    expect(held.host.acknowledge).toHaveBeenCalledTimes(3);
  });

  it("refuses a chunk of an unknown upload once", async () => {
    const { setup: held } = started();

    await held.uploads.handle(chunk(0), session);

    expect(codes(held)).toEqual(["not_found"]);
  });

  it("drops further chunks of a refused upload quietly", async () => {
    const { setup: held, sink: voice } = started();

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(chunk(3), session);
    await held.uploads.handle(chunk(0), session);

    expect(codes(held)).toEqual(["invalid"]);
    expect(voice.cancel).toHaveBeenCalledTimes(1);
  });

  it("refuses a chunk beyond the chunk size", async () => {
    const { setup: held } = started();

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(
      chunk(0, PICA_MOBILE_MAXIMUM_VOICE_CHUNK_BYTES + 1),
      session,
    );

    expect(codes(held)).toEqual(["too_large"]);
  });

  it("refuses an upload beyond the total size", async () => {
    const { setup: held } = started();
    const full = PICA_MOBILE_MAXIMUM_VOICE_CHUNK_BYTES;
    const count = Math.floor(CONVERSATION_VOICE_MAXIMUM_BYTES / full);

    await held.uploads.handle(begin(), session);
    for (let index = 0; index <= count; index += 1)
      await held.uploads.handle(chunk(index, full), session);

    expect(codes(held)).toEqual(["too_large"]);
  });

  it("refuses an upload that stays silent", async () => {
    const { setup: held, sink: voice } = started();

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(chunk(0), session);
    vi.advanceTimersByTime(60_000);

    expect(codes(held)).toEqual(["invalid"]);
    expect(held.sent()[0]).toBeDefined();
    expect(voice.cancel).toHaveBeenCalled();
  });
});

describe("PicaMobileVoiceUploads finish", () => {
  it("answers with the stored message", async () => {
    const { setup: held, sink: voice } = started();

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(chunk(0), session);
    await held.uploads.handle(finish(1), session);

    expect(voice.finish).toHaveBeenCalled();
    expect(held.sent().at(-1)?.type).toBe("conversation_message");
  });

  it("answers nothing when the connection closed meanwhile", async () => {
    const { setup: held } = started();

    await held.uploads.handle(begin(), session);
    held.host.isOpen.mockReturnValue(false);
    await held.uploads.handle(finish(0), session);

    expect(held.host.send).not.toHaveBeenCalled();
  });

  it("ends the session when the store reports it", async () => {
    const voice = sink({ kind: "sessionEnded" });
    const held = setup({ kind: "started", sink: voice });

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(finish(0), session);

    expect(held.host.endSession).toHaveBeenCalledWith("f1");
  });

  it("reports a failure of the store", async () => {
    const voice = sink();
    voice.finish.mockRejectedValue(new Error("disk"));
    const held = setup({ kind: "started", sink: voice });

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(finish(0), session);

    expect(held.host.reportFailure).toHaveBeenCalledWith(
      "f1",
      expect.any(Error),
    );
  });

  it("refuses a wrong chunk count", async () => {
    const { setup: held } = started();

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(finish(5), session);

    expect(codes(held)).toEqual(["invalid"]);
  });

  it("answers not found for an unknown upload", async () => {
    const { setup: held } = started();

    await held.uploads.handle(finish(0), session);

    expect(codes(held)).toEqual(["not_found"]);
  });
});

describe("PicaMobileVoiceUploads cancel", () => {
  it("drops an upload without an answer", async () => {
    const { setup: held, sink: voice } = started();

    await held.uploads.handle(begin(), session);
    await held.uploads.handle(cancel(), session);
    await held.uploads.handle(cancel("unknown"), session);

    expect(voice.cancel).toHaveBeenCalledTimes(1);
    expect(held.host.send).not.toHaveBeenCalled();
  });

  it("drops every upload when it stops", async () => {
    const { setup: held, sink: voice } = started();

    await held.uploads.handle(begin("a"), session);
    await held.uploads.handle(begin("b"), session);
    held.uploads.stop();

    expect(voice.cancel).toHaveBeenCalledTimes(2);
  });

  it("stays quiet when a refusal meets a closed connection", async () => {
    const { setup: held } = started();

    held.host.isOpen.mockReturnValue(false);
    await held.uploads.handle(chunk(0), session);

    expect(held.host.send).not.toHaveBeenCalled();
  });
});
