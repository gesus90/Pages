import { expect, it, vi } from "vitest";

import { AgentMediaError } from "@/backend/error/AgentMediaError";

import {
  AGENT_AUDIO_TOOL_SCHEMA,
  AGENT_VIDEO_TOOL_SCHEMA,
  agentMediaTool,
  mediaFileName,
} from "./AgentMediaTool";

import type { AgentMediaToolRun } from "./AgentMediaTool";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const mocks = vi.hoisted(() => ({
  mkdir: vi.fn(async () => undefined),
  writeFile: vi.fn(async () => undefined),
  logged: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  mkdir: mocks.mkdir,
  writeFile: mocks.writeFile,
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

const now = new Date("2026-01-02T03:04:05.678Z");
const turn = doubleOf<never>({
  agentId: "a",
  conversationId: "c",
  employee: {},
  assignment: {},
});

interface Built {
  run: AgentMediaToolRun;
  generation: Record<string, ReturnType<typeof vi.fn>>;
  attachments: Record<string, ReturnType<typeof vi.fn>>;
  pending: Record<string, ReturnType<typeof vi.fn>>;
}

function build(
  options: {
    capability?: unknown;
    generate?: () => Promise<unknown>;
    beyond?: string[];
    release?: () => Promise<unknown>;
    hasClock?: boolean;
  } = {},
): Built {
  const generation = {
    capability: vi.fn(async () => options.capability ?? { canGenerate: true }),
    generate: vi.fn(
      options.generate ??
        (async () => ({
          media: { mimeType: "video/webm", bytes: Buffer.from("x") },
          modelName: "M",
          text: "",
        })),
    ),
  };
  const attachments = {
    stage: vi.fn(
      async (...[, file]: [unknown, { source: AsyncIterable<Uint8Array> }]) => {
        for await (const chunk of file.source) void chunk;
        return { id: "att" };
      },
    ),
    release: vi.fn(options.release ?? (async () => undefined)),
  };
  const pending = { add: vi.fn(() => options.beyond ?? []) };
  const run = agentMediaTool(
    doubleOf<never>({
      generation,
      attachments,
      pending,
      ...(options.hasClock === false ? {} : { now: () => now }),
    }),
    turn,
  );
  return { run, generation, attachments, pending };
}

const signal = new AbortController().signal;

it("validates the tool inputs", () => {
  expect(
    AGENT_VIDEO_TOOL_SCHEMA.safeParse({
      beschreibung: "x",
      dauer: 5,
      seitenverhaeltnis: "16:9",
    }).success,
  ).toBe(true);
  expect(AGENT_VIDEO_TOOL_SCHEMA.safeParse({ beschreibung: "" }).success).toBe(
    false,
  );
  expect(
    AGENT_AUDIO_TOOL_SCHEMA.safeParse({ beschreibung: "x", stimme: "a-b" })
      .success,
  ).toBe(true);
  expect(
    AGENT_AUDIO_TOOL_SCHEMA.safeParse({ beschreibung: "x", stimme: "a b" })
      .success,
  ).toBe(false);
});

it("names files by kind, moment and type", () => {
  expect(mediaFileName("video", now, "video/webm")).toBe(
    "video-20260102T030405.webm",
  );
  expect(mediaFileName("video", now, "x/y")).toBe("video-20260102T030405.mp4");
  expect(mediaFileName("audio", now, "audio/mpeg")).toBe(
    "sound-20260102T030405.mp3",
  );
  expect(mediaFileName("audio", now, "x/y")).toBe("sound-20260102T030405.wav");
});

it("stores a generated video with its options", async () => {
  const { run, generation, pending } = build();

  const result = await run(
    "video",
    "/work",
    { beschreibung: "d", seitenverhaeltnis: "9:16", dauer: 6 },
    signal,
  );

  expect(generation.generate).toHaveBeenCalledWith(
    expect.objectContaining({
      aspectRatio: "9:16",
      durationSeconds: 6,
      prompt: "d",
    }),
  );
  expect(mocks.mkdir).toHaveBeenCalledWith("/work/videos", {
    recursive: true,
    mode: 0o700,
  });
  expect(mocks.writeFile).toHaveBeenCalledWith(
    "/work/videos/video-20260102T030405.webm",
    expect.anything(),
    { mode: 0o600 },
  );
  expect(pending.add).toHaveBeenCalledWith(
    { agentId: "a", conversationId: "c" },
    ["att"],
  );
  expect(result).toMatchObject({ ok: true, error: null });
  expect(JSON.parse(String(result.result))).toMatchObject({
    erzeugt: 1,
    modell: "M",
  });
});

it("stores a generated sound with a voice and the model's text", async () => {
  const { run, generation } = build({
    hasClock: false,
    generate: async () => ({
      media: { mimeType: "audio/wav", bytes: Buffer.from("x") },
      modelName: "M",
      text: "said",
    }),
  });

  const result = await run(
    "audio",
    "/work",
    { beschreibung: "d", stimme: "v" },
    signal,
  );

  expect(generation.generate).toHaveBeenCalledWith(
    expect.objectContaining({ voice: "v" }),
  );
  expect(JSON.parse(String(result.result))).toMatchObject({
    textDesModells: "said",
  });
  expect(mocks.mkdir).toHaveBeenLastCalledWith(
    "/work/sounds",
    expect.anything(),
  );
});

it("omits options a kind does not take", async () => {
  const { run, generation } = build();

  await run("video", "/work", { beschreibung: "d" }, signal);
  await run(
    "audio",
    "/work",
    { beschreibung: "d", dauer: 5, seitenverhaeltnis: "16:9" },
    signal,
  );

  for (const [request] of generation.generate.mock.calls as unknown as [
    Record<string, unknown>,
  ][]) {
    expect(request).not.toHaveProperty("aspectRatio");
    expect(request).not.toHaveProperty("durationSeconds");
    expect(request).not.toHaveProperty("voice");
  }
});

it("refuses files beyond the limit of an answer", async () => {
  const { run, attachments } = build({ beyond: ["att"] });

  const result = await run("video", "/work", { beschreibung: "d" }, signal);

  expect(attachments.release).toHaveBeenCalledWith("a", ["att"]);
  expect(result).toMatchObject({ ok: false, error: "ATTACHMENT_LIMIT" });
});

it("logs a failing release", async () => {
  const { run } = build({
    beyond: ["att"],
    release: async () => {
      throw new Error("release");
    },
  });

  await run("video", "/work", { beschreibung: "d" }, signal);

  expect(mocks.logged).toHaveBeenCalledOnce();
});

it("refuses a model that cannot output the kind", async () => {
  const capability = {
    canGenerate: false,
    reason: "no_media_output",
    modelName: "Plain",
    alternatives: ["Alt"],
  };

  const withAlternatives = await build({ capability }).run(
    "video",
    "/w",
    { beschreibung: "d" },
    signal,
  );
  const without = await build({
    capability: { ...capability, alternatives: [] },
  }).run("audio", "/w", { beschreibung: "d" }, signal);

  expect(withAlternatives).toMatchObject({
    ok: false,
    error: "VIDEO_OUTPUT_UNSUPPORTED",
  });
  expect(withAlternatives.result).toContain("Alt");
  expect(without.result).toContain("Keines der");
  expect(without.error).toBe("AUDIO_OUTPUT_UNSUPPORTED");
});

it("reports media errors with every reason and rethrows others", async () => {
  const codes = [
    "no_media_output",
    "no_media_interface",
    "no_key",
    "provider_failed",
    "provider_unreachable",
    "no_media",
  ] as const;

  for (const code of codes) {
    const result = await build({
      generate: async () => {
        throw new AgentMediaError(code, code === "no_key" ? "" : "detail");
      },
    }).run("video", "/w", { beschreibung: "d" }, signal);
    expect(result.error).toBe(`VIDEO_${code.toUpperCase()}`);
  }
  await expect(
    build({
      generate: async () => {
        throw new Error("boom");
      },
    }).run("audio", "/w", { beschreibung: "d" }, signal),
  ).rejects.toThrow("boom");
});
