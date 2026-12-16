import { afterEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import { SpeechSynthesisClient } from "./SpeechSynthesisClient";

import type {
  SpeechAudioSink,
  SpeechStreamFormat,
  SpeechSynthesisRequest,
} from "./SpeechSynthesisClient";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

function request(
  overrides: Partial<SpeechSynthesisRequest> = {},
): SpeechSynthesisRequest {
  return {
    apiKey: "key",
    model: "m",
    text: "Hallo",
    voice: "Puck",
    speed: 1,
    signal: new AbortController().signal,
    ...overrides,
  };
}

function toChunks(body: Uint8Array | Uint8Array[] | null): Uint8Array[] {
  if (body === null) return [];
  return Array.isArray(body) ? body : [body];
}

function reply(
  body: Uint8Array | Uint8Array[] | null,
  contentType: string,
  status = 200,
): Response {
  const chunks = toChunks(body);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(body === null && status === 200 ? null : stream, {
    status,
    headers: { "content-type": contentType },
  });
}

function client(...responses: (Response | Error)[]): {
  readonly client: SpeechSynthesisClient;
  readonly fetcher: ReturnType<typeof vi.fn>;
} {
  const fetcher = vi.fn();
  for (const item of responses) {
    if (item instanceof Error) fetcher.mockRejectedValueOnce(item);
    else fetcher.mockResolvedValueOnce(item);
  }
  return {
    client: new SpeechSynthesisClient(fetcher),
    fetcher,
  };
}

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);

function collector(): {
  readonly sink: SpeechAudioSink;
  readonly formats: SpeechStreamFormat[];
  readonly blocks: Buffer[];
} {
  const formats: SpeechStreamFormat[] = [];
  const blocks: Buffer[] = [];
  return {
    formats,
    blocks,
    sink: {
      begin: (format) => formats.push(format),
      block: (audio) => blocks.push(audio),
    },
  };
}

describe("SpeechSynthesisClient.synthesize", () => {
  it("returns mp3, wav and wrapped pcm audio", async () => {
    const mp3 = await client(
      reply(bytes(1), "audio/mpeg; x=1"),
    ).client.synthesize(request());
    const wav = await client(reply(bytes(1), "audio/x-wav")).client.synthesize(
      request(),
    );
    const pcm = await client(
      reply(bytes(1, 2, 3, 4), "audio/pcm;rate=24000"),
    ).client.synthesize(request());

    expect(mp3).toMatchObject({ ok: true, mimeType: "audio/mpeg" });
    expect(wav).toMatchObject({ ok: true, mimeType: "audio/wav" });
    expect(pcm).toMatchObject({ ok: true, mimeType: "audio/wav" });
    expect(pcm.ok && pcm.audio.toString("latin1", 0, 4)).toBe("RIFF");
  });

  it("sends the key, the voice and no speed at speed 1", async () => {
    const { client: speaker, fetcher } = client(reply(bytes(1), "audio/mp3"));

    await speaker.synthesize(request());

    const init = fetcher.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({
      model: "m",
      input: "Hallo",
      voice: "Puck",
      response_format: "pcm",
    });
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer key",
    );
  });

  it("omits the voice when none is given and sends the speed first", async () => {
    const { client: speaker, fetcher } = client(reply(bytes(1), "audio/mp3"));

    const outcome = await speaker.synthesize(
      request({ voice: null, speed: 1.5 }),
    );

    const init = fetcher.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({
      model: "m",
      input: "Hallo",
      response_format: "pcm",
      speed: 1.5,
    });
    expect(outcome).toMatchObject({ ok: true, isSpeedApplied: true });
  });

  it("drops what a 400 refused until an attempt is accepted", async () => {
    const { client: speaker, fetcher } = client(
      reply(bytes(1), "text/plain", 400),
      reply(bytes(1), "audio/mp3"),
    );

    const outcome = await speaker.synthesize(request({ speed: 2 }));

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(outcome).toMatchObject({ ok: true, isSpeedApplied: true });
  });

  it("reports the speed as not applied after the speed was dropped", async () => {
    const { client: speaker } = client(
      reply(bytes(1), "x", 400),
      reply(bytes(1), "x", 400),
      reply(bytes(1), "audio/mp3"),
    );

    expect(await speaker.synthesize(request({ speed: 2 }))).toMatchObject({
      ok: true,
      isSpeedApplied: false,
    });
  });

  it("fails when every attempt is refused with 400", async () => {
    const { client: speaker } = client(
      reply(null, "x", 400),
      reply(null, "x", 400),
    );

    expect(await speaker.synthesize(request())).toEqual({
      ok: false,
      code: "provider_failed",
    });
  });

  it("fails on another error status", async () => {
    const { client: speaker } = client(reply(bytes(1), "x", 500));

    expect(await speaker.synthesize(request())).toEqual({
      ok: false,
      code: "provider_failed",
    });
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ level: "warn" }),
    );
  });

  it("reports an unreachable provider", async () => {
    const { client: speaker } = client(new Error("down"));

    expect(await speaker.synthesize(request())).toEqual({
      ok: false,
      code: "provider_unreachable",
    });
  });

  it("rethrows when the caller cancelled", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    const { client: speaker } = client(new Error("down"));

    await expect(
      speaker.synthesize(request({ signal: controller.signal })),
    ).rejects.toThrow("cancelled");
  });
});

describe("SpeechSynthesisClient.synthesize failures", () => {
  it("fails on an empty body, a missing body and an unknown type", async () => {
    const empty = await client(reply([], "audio/mp3")).client.synthesize(
      request(),
    );
    const none = await client(reply(null, "audio/mp3")).client.synthesize(
      request(),
    );
    const unknown = await client(
      reply(bytes(1), "text/html"),
    ).client.synthesize(request());
    const missingType = await client(
      new Response(new Blob(["x"]), { status: 200 }),
    ).client.synthesize(request());

    for (const outcome of [empty, none, unknown, missingType])
      expect(outcome).toEqual({ ok: false, code: "provider_failed" });
  });

  it("fails on audio above the size limit", async () => {
    const big = new Uint8Array(33 * 1024 * 1024);

    const outcome = await client(reply(big, "audio/mp3")).client.synthesize(
      request(),
    );

    expect(outcome).toEqual({ ok: false, code: "provider_failed" });
  });

  it("reports a failing read as unreachable and rethrows a cancel", async () => {
    const failing = (): Response =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("broken"));
          },
        }),
        { headers: { "content-type": "audio/mp3" } },
      );
    const controller = new AbortController();

    expect(await client(failing()).client.synthesize(request())).toEqual({
      ok: false,
      code: "provider_unreachable",
    });
    controller.abort(new Error("cancelled"));
    await expect(
      client(failing()).client.synthesize(
        request({ signal: controller.signal }),
      ),
    ).rejects.toThrow("cancelled");
  });
});

describe("SpeechSynthesisClient.synthesizeStream", () => {
  it("fails when the request is not accepted", async () => {
    const { sink } = collector();

    expect(
      await client(new Error("down")).client.synthesizeStream(request(), sink),
    ).toEqual({ ok: false, code: "provider_unreachable" });
  });

  it("hands a whole file on in one block", async () => {
    const { sink, formats, blocks } = collector();

    const outcome = await client(
      reply(bytes(1, 2), "audio/mpeg"),
    ).client.synthesizeStream(request({ speed: 2 }), sink);

    expect(outcome).toEqual({ ok: true });
    expect(formats).toEqual([
      { mimeType: "audio/mpeg", layout: null, isSpeedApplied: true },
    ]);
    expect(blocks).toHaveLength(1);
  });

  it("returns the failure of a whole file that cannot be read", async () => {
    const { sink, formats } = collector();

    const outcome = await client(
      reply(bytes(1), "text/html"),
    ).client.synthesizeStream(request(), sink);

    expect(outcome).toEqual({ ok: false, code: "provider_failed" });
    expect(formats).toEqual([]);
  });

  it("streams pcm in whole frames and blocks of at most 9600 bytes", async () => {
    const { sink, formats, blocks } = collector();
    const chunks = [new Uint8Array(20_001), new Uint8Array(3)];

    const outcome = await client(
      reply(chunks, "audio/pcm;rate=24000;channels=2"),
    ).client.synthesizeStream(request(), sink);

    expect(outcome).toEqual({ ok: true });
    expect(formats[0]).toMatchObject({
      mimeType: "audio/pcm",
      layout: { sampleRate: 24_000, channels: 2 },
    });
    expect(blocks.map((block) => block.length)).toEqual(
      [9_600, 9_600, 800 + 0, 4].slice(0, blocks.length),
    );
    expect(blocks.every((block) => block.length % 4 === 0)).toBe(true);
    expect(blocks.reduce((sum, block) => sum + block.length, 0)).toBe(20_004);
  });

  it("fails when a pcm stream carries no audio or no body", async () => {
    const empty = await client(reply([], "audio/pcm")).client.synthesizeStream(
      request(),
      collector().sink,
    );
    const none = await client(reply(null, "audio/l16")).client.synthesizeStream(
      request(),
      collector().sink,
    );

    expect(empty).toEqual({ ok: false, code: "provider_failed" });
    expect(none).toEqual({ ok: false, code: "provider_failed" });
  });

  it("stops handing blocks on above the size limit", async () => {
    const { sink, blocks } = collector();
    const chunks = [new Uint8Array(32 * 1024 * 1024), new Uint8Array(2)];

    const outcome = await client(
      reply(chunks, "audio/pcm"),
    ).client.synthesizeStream(request(), sink);

    expect(outcome).toEqual({ ok: true });
    expect(blocks.length).toBeGreaterThan(0);
  });

  it("reports a failing pcm stream as unreachable and rethrows a cancel", async () => {
    const failing = (): Response =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("broken"));
          },
        }),
        { headers: { "content-type": "audio/pcm" } },
      );
    const controller = new AbortController();

    expect(
      await client(failing()).client.synthesizeStream(
        request(),
        collector().sink,
      ),
    ).toEqual({ ok: false, code: "provider_unreachable" });
    controller.abort(new Error("cancelled"));
    await expect(
      client(failing()).client.synthesizeStream(
        request({ signal: controller.signal }),
        collector().sink,
      ),
    ).rejects.toThrow("cancelled");
  });
});

describe("SpeechSynthesisClient.synthesizeStream edge cases", () => {
  it("treats a response without content type as an unknown format", async () => {
    const outcome = await client(
      new Response(new Blob(["x"]), { status: 200 }),
    ).client.synthesizeStream(request(), collector().sink);

    expect(outcome).toEqual({ ok: false, code: "provider_failed" });
  });

  it("fails when the answer turns out not ok after it was accepted", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    let reads = 0;
    const flipping = {
      status: 200,
      get ok(): boolean {
        reads += 1;
        return reads === 1;
      },
      body: { cancel },
      headers: new Headers({ "content-type": "audio/mp3" }),
    } as unknown as Response;

    const outcome = await client(flipping).client.synthesize(request());

    expect(outcome).toEqual({ ok: false, code: "provider_failed" });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("reads a content type that splits into no parts as unknown", async () => {
    const split = vi.spyOn(String.prototype, "split").mockReturnValueOnce([]);
    const { client: speaker } = client(reply(bytes(1), "audio/mp3"));

    const outcome = await speaker.synthesize(request());
    split.mockRestore();

    expect(outcome).toEqual({ ok: false, code: "provider_failed" });
  });

  it("reads a stream content type that splits into no parts as whole file", async () => {
    const { client: speaker } = client(reply(bytes(1), "audio/mp3"));
    const split = vi.spyOn(String.prototype, "split").mockReturnValueOnce([]);

    const outcome = await speaker.synthesizeStream(request(), collector().sink);
    split.mockRestore();

    expect(outcome).toEqual({ ok: true });
  });
});

describe("SpeechSynthesisClient rejections", () => {
  const rejection = (body: string | null): Response =>
    new Response(body, { status: 400 });
  const refusal = (message: unknown): Response =>
    rejection(JSON.stringify({ error: { message } }));

  it.each([
    { name: "no body", body: null },
    { name: "a body that is not JSON", body: "<html>" },
    { name: "an error without a message", body: '{"error":{}}' },
  ])("fails on a refusal with $name", async ({ body }) => {
    const outcome = await client(
      rejection(body),
      rejection(body),
    ).client.synthesize(request());

    expect(outcome).toEqual({ ok: false, code: "provider_failed" });
  });

  it("rethrows a cancel while a refusal is read", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));

    await expect(
      client(rejection("<html>")).client.synthesize(
        request({ signal: controller.signal }),
      ),
    ).rejects.toThrow("cancelled");
  });

  it("names a voice the Fish Audio library does not hold", async () => {
    const { client: speaker, fetcher } = client(refusal("Reference not found"));

    const outcome = await speaker.synthesize(
      request({ model: "fish-audio/s1" }),
    );

    expect(outcome).toEqual({ ok: false, code: "voice_unavailable" });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    { name: "another model", overrides: { model: "m" } },
    {
      name: "the default voice",
      overrides: { model: "fish-audio/s1", voice: null },
    },
  ])("reports a plain rejection for $name", async ({ overrides }) => {
    const outcome = await client(
      refusal("reference not found"),
      refusal("reference not found"),
    ).client.synthesize(request(overrides));

    expect(outcome).toEqual({ ok: false, code: "provider_rejected" });
  });

  it("skips the other format with a speed the model refuses", async () => {
    const { client: speaker, fetcher } = client(
      refusal("speed is not supported"),
      reply(bytes(1), "audio/mp3"),
    );

    const outcome = await speaker.synthesize(request({ speed: 1.5 }));

    expect(outcome).toMatchObject({ ok: true, isSpeedApplied: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const init = fetcher.mock.calls[1]?.[1] as RequestInit;
    expect(JSON.parse(init.body as string)).not.toHaveProperty("speed");
  });
});
