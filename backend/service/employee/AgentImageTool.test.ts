import { beforeEach, expect, it, vi } from "vitest";

import { AgentImageError } from "@/backend/error/AgentImageError";

import { AGENT_IMAGE_TOOL_SCHEMA, agentImageTool } from "./AgentImageTool";

import type {
  AgentImageToolDependencies,
  AgentImageTurn,
} from "./AgentImageTool";

const mocks = vi.hoisted(() => ({
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  logged: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  mkdir: mocks.mkdir,
  writeFile: mocks.writeFile,
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

const turn = {
  agentId: "a",
  conversationId: "c",
  employee: {},
  assignment: {},
} as unknown as AgentImageTurn;
/** Reads the JSON the tool answered with. */
function parsedResult(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>;
}

const signal = new AbortController().signal;
const moment = new Date("2026-02-03T04:05:06.789Z");

function image(mimeType: string): { mimeType: string; bytes: Buffer } {
  return { mimeType, bytes: Buffer.from("img") };
}

function setup(overrides: Partial<Record<string, unknown>> = {}): {
  dependencies: AgentImageToolDependencies;
  generate: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
  add: ReturnType<typeof vi.fn>;
  stage: ReturnType<typeof vi.fn>;
} {
  const generate = vi.fn(async () => ({
    modelName: "M",
    text: "",
    images: [image("image/png")],
  }));
  const release = vi.fn(async () => undefined);
  const add = vi.fn(() => [] as string[]);
  const stage = vi.fn(async () => ({ id: "att" }));
  const dependencies = {
    generation: {
      capability: async () => ({ canGenerate: true, modelName: "M" }),
      generate,
    },
    attachments: { stage, release },
    pending: { add },
    files: {
      inspect: async () => ({ mimeType: "image/png", sizeBytes: 1 }),
      open: () =>
        (async function* () {
          yield new Uint8Array([1]);
          yield new Uint8Array([2]);
        })(),
    },
    now: () => moment,
    ...overrides,
  } as unknown as AgentImageToolDependencies;
  return { dependencies, generate, release, add, stage };
}

beforeEach(() => {
  vi.clearAllMocks();
});

it("validates the tool input", () => {
  expect(
    AGENT_IMAGE_TOOL_SCHEMA.safeParse({ beschreibung: " x " }).data,
  ).toEqual({ beschreibung: "x" });
  expect(AGENT_IMAGE_TOOL_SCHEMA.safeParse({ beschreibung: "" }).success).toBe(
    false,
  );
});

it("generates and stores images with defaults", async () => {
  const { dependencies, generate, stage } = setup();

  const result = await agentImageTool(dependencies, turn)(
    "/work",
    { beschreibung: "cat" },
    signal,
  );

  expect(result.ok).toBe(true);
  expect(result.error).toBeNull();
  expect(generate).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: "cat", count: 1, templates: [] }),
  );
  expect(generate.mock.calls[0]?.[0]).not.toHaveProperty("aspectRatio");
  expect(mocks.mkdir).toHaveBeenCalledWith("/work/bilder", {
    recursive: true,
    mode: 0o700,
  });
  expect(mocks.writeFile).toHaveBeenCalledWith(
    "/work/bilder/bild-20260203T040506-1.png",
    expect.anything(),
    { mode: 0o600 },
  );
  expect(stage).toHaveBeenCalledOnce();
  const source = stage.mock.calls[0]?.[1].source as AsyncIterable<Uint8Array>;
  const chunks: Uint8Array[] = [];
  for await (const chunk of source) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe("img");
  const parsed = parsedResult(String(result.result));
  expect(parsed.erzeugt).toBe(1);
  expect(parsed).not.toHaveProperty("textDesModells");
  expect(parsed).not.toHaveProperty("hinweis");
});

it("passes templates, aspect ratio and text, and names unknown types png", async () => {
  const { dependencies, generate } = setup();
  (
    dependencies.generation.generate as ReturnType<typeof vi.fn>
  ).mockResolvedValue({
    modelName: "M",
    text: "note",
    images: [image("image/x-odd"), image("image/jpeg")],
  });

  const result = await agentImageTool(dependencies, turn)(
    "/work",
    {
      beschreibung: "cat",
      anzahl: 2,
      seitenverhaeltnis: "1:1",
      vorlagen: ["t"],
    },
    signal,
  );

  const request = generate.mock.calls[0]?.[0] as
    Record<string, unknown> | undefined;
  expect(request?.aspectRatio).toBe("1:1");
  expect(request?.count).toBe(2);
  expect(request?.templates).toEqual([
    { mimeType: "image/png", bytes: Buffer.from([1, 2]) },
  ]);
  const parsed = parsedResult(String(result.result));
  expect(parsed.dateien).toEqual([
    "bild-20260203T040506-1.png",
    "bild-20260203T040506-2.jpg",
  ]);
  expect(parsed.textDesModells).toBe("note");
});

it("releases attachments beyond the limit and reports a hint", async () => {
  const { dependencies, release } = setup();
  (dependencies.pending.add as ReturnType<typeof vi.fn>).mockReturnValue([
    "att",
  ]);

  const result = await agentImageTool(dependencies, turn)(
    "/work",
    { beschreibung: "cat" },
    signal,
  );

  expect(release).toHaveBeenCalledWith("a", ["att"]);
  const parsed = parsedResult(String(result.result));
  expect(parsed.erzeugt).toBe(0);
  expect(parsed.hinweis).toContain("zehn");
});

it("logs a failed release and still answers", async () => {
  const { dependencies } = setup();
  const failure = new Error("gone");
  (dependencies.pending.add as ReturnType<typeof vi.fn>).mockReturnValue([
    "att",
  ]);
  (
    dependencies.attachments.release as ReturnType<typeof vi.fn>
  ).mockRejectedValue(failure);

  const result = await agentImageTool(dependencies, turn)(
    "/work",
    { beschreibung: "cat" },
    signal,
  );

  expect(result.ok).toBe(true);
  expect(mocks.logged).toHaveBeenCalledWith("AgentImageTool", failure);
});

it("uses the real clock without a clock dependency", async () => {
  const { dependencies } = setup({ now: undefined });

  const result = await agentImageTool(dependencies, turn)(
    "/work",
    { beschreibung: "cat" },
    signal,
  );

  expect(result.ok).toBe(true);
});

it("refuses with the alternatives when the model cannot generate", async () => {
  const { dependencies } = setup({
    generation: {
      capability: async () => ({
        canGenerate: false,
        modelName: "Old",
        reason: "no_image_output",
        alternatives: ["A", "B"],
      }),
    },
  });

  const result = await agentImageTool(dependencies, turn)(
    "/work",
    { beschreibung: "cat" },
    signal,
  );

  expect(result.ok).toBe(false);
  expect(result.error).toBe("IMAGE_OUTPUT_UNSUPPORTED");
  expect(result.result).toContain("A, B");
});

it("refuses without alternatives", async () => {
  const { dependencies } = setup({
    generation: {
      capability: async () => ({
        canGenerate: false,
        modelName: "Old",
        reason: "no_key",
        alternatives: [],
      }),
    },
  });

  const result = await agentImageTool(dependencies, turn)(
    "/work",
    { beschreibung: "cat" },
    signal,
  );

  expect(result.result).toContain("Keines");
});

it("reports a provider failure with and without detail", async () => {
  const { dependencies, generate } = setup();
  const run = agentImageTool(dependencies, turn);
  generate.mockRejectedValueOnce(new AgentImageError("provider_failed", "bad"));
  generate.mockRejectedValueOnce(new AgentImageError("no_images"));

  const withDetail = await run("/w", { beschreibung: "x" }, signal);
  const without = await run("/w", { beschreibung: "x" }, signal);

  expect(withDetail.error).toBe("IMAGE_PROVIDER_FAILED");
  expect(withDetail.result).toContain("(bad)");
  expect(without.error).toBe("IMAGE_NO_IMAGES");
  expect(without.result).not.toContain("(");
});

it("rejects templates that are strings, of a wrong type or too large", async () => {
  for (const checked of [
    "problem",
    { mimeType: "text/plain", sizeBytes: 1 },
    { mimeType: "image/png", sizeBytes: 21 * 1024 * 1024 },
  ]) {
    const { dependencies } = setup({
      files: { inspect: async () => checked },
    });

    const result = await agentImageTool(dependencies, turn)(
      "/w",
      { beschreibung: "x", vorlagen: ["t"] },
      signal,
    );

    expect(result.error).toBe("IMAGE_INVALID_TEMPLATE");
  }
});

it("rethrows unknown errors", async () => {
  const { dependencies, generate } = setup();
  generate.mockRejectedValue(new Error("boom"));

  await expect(
    agentImageTool(dependencies, turn)("/w", { beschreibung: "x" }, signal),
  ).rejects.toThrow("boom");
});
