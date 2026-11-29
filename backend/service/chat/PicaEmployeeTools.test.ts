import { expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import { registerPicaEmployeeTools } from "./PicaEmployeeTools";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { PicaToolsInput } from "./PicaTools";

interface RegisteredTool {
  readonly id: string;
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<{ ok: boolean; result: string | null; error: string | null }>;
}

const OUTCOME = { ok: true, result: "generated", error: null };

interface Inputs {
  authorize: ReturnType<typeof vi.fn>;
  searchMemory: ReturnType<typeof vi.fn>;
  readConversationContext: ReturnType<typeof vi.fn>;
  readOwnChat: ReturnType<typeof vi.fn>;
  logbook: {
    remember: ReturnType<typeof vi.fn>;
    search: ReturnType<typeof vi.fn>;
    read: ReturnType<typeof vi.fn>;
  };
  generateImages: ReturnType<typeof vi.fn>;
  generateMedia: ReturnType<typeof vi.fn>;
  readAttachments: ReturnType<typeof vi.fn>;
}

function inputOf(): Inputs {
  return {
    authorize: vi.fn(async () => undefined),
    searchMemory: vi.fn(async () => ["entry"]),
    readConversationContext: vi.fn(async () => ({ summary: "s" })),
    readOwnChat: vi.fn(async () => ({ messages: [] })),
    logbook: {
      remember: vi.fn(async () => ({ stored: true })),
      search: vi.fn(async () => ({ entries: [] })),
      read: vi.fn(async () => ({ entries: [] })),
    },
    generateImages: vi.fn(async () => OUTCOME),
    generateMedia: vi.fn(async () => OUTCOME),
    readAttachments: vi.fn(async () => OUTCOME),
  };
}

function setup(
  input: Partial<ReturnType<typeof inputOf>>,
  isBudgetLeft = true,
): {
  run: (
    id: string,
    parameters: unknown,
  ) => ReturnType<RegisteredTool["execute"]>;
  tools: Map<string, RegisteredTool>;
} {
  const tools = new Map<string, RegisteredTool>();
  const registry = {
    register: vi.fn((tool: RegisteredTool) => tools.set(tool.id, tool)),
  } as unknown as RuntimeToolRegistry;
  registerPicaEmployeeTools(
    registry,
    input as unknown as Pick<PicaToolsInput, "authorize">,
    () => isBudgetLeft,
  );
  const context: RuntimeExecutionContext = {
    userId: "u1",
    sessionId: "s1",
    runId: "r1",
    signal: new AbortController().signal,
    authorize: async () => undefined,
  };
  const run = (
    id: string,
    parameters: unknown,
  ): ReturnType<RegisteredTool["execute"]> => {
    const tool = tools.get(id);
    if (!tool) throw new Error(`Missing tool: ${id}`);
    return tool.execute(parameters, context);
  };
  return { run, tools };
}

const CALLS: readonly (readonly [string, unknown])[] = [
  ["memory_search", { query: "q" }],
  ["read_conversation_context", { conversationId: "c" }],
  ["chat_lesen", {}],
  ["lagebuch_merken", { art: "fakt", text: "t" }],
  ["lagebuch_suchen", { text: "t" }],
  ["lagebuch_lesen", {}],
  ["bilder_erzeugen", { beschreibung: "b" }],
  ["video_erzeugen", { beschreibung: "b" }],
  ["audio_erzeugen", { beschreibung: "b" }],
  ["anhaenge_suchen", {}],
  ["anhang_lesen", { kennung: "k" }],
];

it("registers nothing the job does not provide", () => {
  expect(setup({ authorize: vi.fn() }).tools.size).toBe(0);
});

it("registers every tool of a full job", () => {
  const { tools } = setup(inputOf());

  expect([...tools.keys()].sort()).toEqual(CALLS.map(([id]) => id).sort());
});

it("runs every tool after authorizing the turn", async () => {
  const input = inputOf();
  const { run } = setup(input);

  for (const [id, parameters] of CALLS)
    await expect(run(id, parameters)).resolves.toMatchObject({ ok: true });

  expect(input.authorize).toHaveBeenCalledTimes(CALLS.length);
  expect(input.searchMemory).toHaveBeenCalledWith("q");
  expect(input.logbook.remember).toHaveBeenCalled();
  expect(input.generateMedia).toHaveBeenCalledWith(
    "audio",
    { beschreibung: "b" },
    expect.anything(),
  );
  expect(input.readAttachments).toHaveBeenCalledWith(
    "lesen",
    { kennung: "k" },
    expect.anything(),
  );
  await expect(run("memory_search", { query: "q" })).resolves.toEqual({
    ok: true,
    result: '["entry"]',
    error: null,
  });
});

it("stops every tool at the step limit", async () => {
  const input = inputOf();
  const { run } = setup(input, false);

  for (const [id, parameters] of CALLS)
    await expect(run(id, parameters)).resolves.toEqual({
      ok: false,
      result: null,
      error: "STEP_LIMIT",
    });

  expect(input.searchMemory).not.toHaveBeenCalled();
});

it("reads a foreign group as missing and rethrows other errors", async () => {
  const input = inputOf();
  const { run } = setup(input);
  input.readConversationContext.mockRejectedValueOnce(
    new ConversationError("not_found"),
  );
  input.readConversationContext.mockRejectedValueOnce(new Error("boom"));

  await expect(
    run("read_conversation_context", { conversationId: "c" }),
  ).resolves.toEqual({ ok: false, result: null, error: "NOT_FOUND" });
  await expect(
    run("read_conversation_context", { conversationId: "c" }),
  ).rejects.toThrow("boom");
});
