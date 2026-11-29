import { afterEach, describe, expect, it, vi } from "vitest";

import { SpeechProviderClient } from "./SpeechProviderClient";

import type { SpeechProviderRequest } from "./SpeechProviderClient";

const logEvent = vi.hoisted(() => vi.fn());

vi.mock("@/backend/logging/Logger", () => ({ logEvent }));

function request(
  overrides: Partial<SpeechProviderRequest> = {},
): SpeechProviderRequest {
  return {
    provider: "openrouter",
    apiKey: "sk-secret",
    model: "stt-model",
    audio: Buffer.from("abc"),
    mimeType: "audio/wav",
    signal: new AbortController().signal,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

afterEach(() => {
  logEvent.mockClear();
});

describe("SpeechProviderClient", () => {
  it("sends the recording and returns the text without the key", async () => {
    const fetcher = vi.fn(() =>
      Promise.resolve(jsonResponse({ text: "  hello sk-secret world " })),
    );
    const outcome = await new SpeechProviderClient(fetcher).transcribe(
      request(),
    );

    expect(outcome).toEqual({ ok: true, text: "hello  world" });
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain("/audio/transcriptions");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body as string)).toEqual({
      model: "stt-model",
      input_audio: { data: "YWJj", format: "wav" },
      response_format: "json",
    });
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ level: "debug" }),
    );
  });

  it("asks for mp3 format with an mp3 recording", async () => {
    const fetcher = vi.fn(() => Promise.resolve(jsonResponse({ text: "x" })));
    await new SpeechProviderClient(fetcher).transcribe(
      request({ mimeType: "audio/mpeg" }),
    );
    const init = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1];

    expect(JSON.parse(init.body as string).input_audio.format).toBe("mp3");
  });

  it("reports an unreachable provider", async () => {
    const fetcher = vi.fn(() => Promise.reject(new Error("down")));

    await expect(
      new SpeechProviderClient(fetcher).transcribe(request()),
    ).resolves.toEqual({ ok: false, code: "provider_unreachable" });
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ level: "warn" }),
    );
  });

  it("rethrows when the caller cancelled during the request", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    const fetcher = vi.fn(() => Promise.reject(new Error("aborted")));

    await expect(
      new SpeechProviderClient(fetcher).transcribe(
        request({ signal: controller.signal }),
      ),
    ).rejects.toThrow("cancelled");
  });

  it("fails on a non-success status", async () => {
    const fetcher = vi.fn(() =>
      Promise.resolve(jsonResponse({ text: "x" }, 500)),
    );

    await expect(
      new SpeechProviderClient(fetcher).transcribe(request()),
    ).resolves.toEqual({ ok: false, code: "provider_failed" });
  });

  it.each([
    ["an answer without a text", jsonResponse({ other: 1 })],
    ["an array answer", jsonResponse([1])],
    ["a null answer", jsonResponse(null)],
    ["invalid JSON", new Response("not json")],
    ["an empty body", new Response(null)],
    ["an oversized answer", new Response("x".repeat(1024 * 1024 + 1))],
  ])("fails on %s", async (name, response) => {
    expect(name).not.toBe("");
    const fetcher = vi.fn(() => Promise.resolve(response));

    await expect(
      new SpeechProviderClient(fetcher).transcribe(request()),
    ).resolves.toEqual({ ok: false, code: "provider_failed" });
  });
});

describe("SpeechProviderClient reading", () => {
  it("fails when reading the body breaks", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("broken");
      },
    });
    const fetcher = vi.fn(() =>
      Promise.resolve(new Response(body, { status: 200 })),
    );
    const outcome = await new SpeechProviderClient(fetcher).transcribe(
      request(),
    );

    expect(outcome).toEqual({ ok: false, code: "provider_failed" });
  });

  it("is unreachable when the request signal aborted while reading", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const timed = new AbortController();
    timeout.mockReturnValue(timed.signal);
    const body = new ReadableStream<Uint8Array>({
      pull() {
        timed.abort();
        throw new Error("broken");
      },
    });
    const fetcher = vi.fn(() => Promise.resolve(new Response(body)));
    const outcome = await new SpeechProviderClient(fetcher).transcribe(
      request(),
    );
    timeout.mockRestore();

    expect(outcome).toEqual({ ok: false, code: "provider_unreachable" });
  });

  it("rethrows a cancellation while reading the body", async () => {
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      pull() {
        controller.abort(new Error("cancelled"));
        throw new Error("broken");
      },
    });
    const fetcher = vi.fn(() => Promise.resolve(new Response(body)));

    await expect(
      new SpeechProviderClient(fetcher).transcribe(
        request({ signal: controller.signal }),
      ),
    ).rejects.toThrow("cancelled");
  });

  it("uses the global fetch by default", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse({ text: "ok" }));
    const outcome = await new SpeechProviderClient().transcribe(request());
    spy.mockRestore();

    expect(outcome).toEqual({ ok: true, text: "ok" });
  });
});
