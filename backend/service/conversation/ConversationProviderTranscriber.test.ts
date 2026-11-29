import { Readable } from "node:stream";

import { afterEach, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import { ConversationProviderTranscriber } from "./ConversationProviderTranscriber";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));
vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(async () => "  secret-key\n"),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

function input(mimeType = "audio/webm"): {
  readonly open: () => Readable;
  readonly mimeType: string;
  readonly sizeBytes: number;
} {
  return {
    open: () => Readable.from([Buffer.from("ab"), "cd"]),
    mimeType,
    sizeBytes: 4,
  };
}

function stubFetch(response: Response | Error): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function sentRequest(fetchMock: ReturnType<typeof vi.fn>): {
  readonly url: string;
  readonly init: RequestInit;
} {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return { url, init };
}

const SPEECH = {
  model: "whisper",
  url: "https://speech.example/v1/audio/transcriptions",
  apiKeyFile: "/keys/speech",
};

it("sends the audio with the key and returns the text", async () => {
  const fetchMock = stubFetch(jsonResponse({ text: "hello" }));

  const outcome = await new ConversationProviderTranscriber(SPEECH).transcribe(
    input("audio/webm;codecs=opus"),
  );

  expect(outcome).toEqual({ ok: true, text: "hello" });
  const { url, init } = sentRequest(fetchMock);
  expect(url).toBe(SPEECH.url);
  expect(new Headers(init.headers).get("Authorization")).toBe(
    "Bearer secret-key",
  );
  const form = init.body as FormData;
  expect(form.get("model")).toBe("whisper");
  const file = form.get("file") as File;
  expect(file.name).toBe("voice.webm");
  expect(await file.text()).toBe("abcd");
  expect(logEvent).not.toHaveBeenCalled();
});

it("sends no key without a key file and names unknown types as wav", async () => {
  const fetchMock = stubFetch(jsonResponse({ text: "hi" }));

  await new ConversationProviderTranscriber({
    ...SPEECH,
    apiKeyFile: null,
  }).transcribe(input("application/octet-stream"));

  const { init } = sentRequest(fetchMock);
  expect(new Headers(init.headers).has("Authorization")).toBe(false);
  expect(((init.body as FormData).get("file") as File).name).toBe("voice.wav");
});

it("names a file by the type of the video", async () => {
  const fetchMock = stubFetch(jsonResponse({ text: "hi" }));

  await new ConversationProviderTranscriber(SPEECH).transcribe(
    input(" Video/QuickTime "),
  );

  expect(
    ((sentRequest(fetchMock).init.body as FormData).get("file") as File).name,
  ).toBe("video.mov");
});

it("logs a refusal with its status", async () => {
  stubFetch(new Response("no", { status: 503 }));

  expect(
    await new ConversationProviderTranscriber(SPEECH).transcribe(input()),
  ).toEqual({ ok: false });
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      level: "warn",
      metadata: { reason: "refused", model: "whisper", status: 503 },
    }),
  );
});

it.each([
  { name: "a body that is no object", body: "text" },
  { name: "a null body", body: null },
  { name: "an object without text", body: { other: 1 } },
  { name: "a text that is no string", body: { text: 3 } },
  { name: "a blank text", body: { text: "  " } },
])("counts $name as an empty recognition", async ({ body }) => {
  stubFetch(jsonResponse(body));

  expect(
    await new ConversationProviderTranscriber(SPEECH).transcribe(input()),
  ).toEqual({ ok: false });
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      metadata: { reason: "empty", model: "whisper" },
    }),
  );
});

it("logs a failed request with its error and never rejects", async () => {
  const error = new Error("network");
  stubFetch(error);

  expect(
    await new ConversationProviderTranscriber(SPEECH).transcribe(input()),
  ).toEqual({ ok: false });
  expect(logEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      error,
      metadata: { reason: "request_failed", model: "whisper" },
    }),
  );
});
