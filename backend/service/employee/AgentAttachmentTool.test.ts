import path from "node:path";

import { expect, it, vi } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import { agentAttachmentTool } from "./AgentAttachmentTool";

import type { AgentAttachmentToolDependencies } from "./AgentAttachmentTool";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  mkdir: vi.fn(() => Promise.resolve()),
  writeFile: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("node:fs/promises", () => ({
  mkdir: mocks.mkdir,
  writeFile: mocks.writeFile,
}));

const turn = { agentId: "agent", conversationId: "conv", canSeeImages: true };
const signal = new AbortController().signal;

interface Setup {
  readonly run: ReturnType<typeof agentAttachmentTool>;
  readonly search: ReturnType<typeof vi.fn>;
  readonly read: ReturnType<typeof vi.fn>;
}

function setup(options: {
  readonly found?: { hits: unknown[]; total: number };
  readonly reading?: { result: Record<string, unknown>; images: unknown[] };
  readonly error?: Error;
}): Setup {
  const search = vi.fn(() =>
    options.error
      ? Promise.reject(options.error)
      : Promise.resolve(options.found ?? { hits: [], total: 0 }),
  );
  const read = vi.fn(() =>
    options.error
      ? Promise.reject(options.error)
      : Promise.resolve(options.reading ?? { result: {}, images: [] }),
  );
  const dependencies = {
    library: { search, read },
  } as unknown as AgentAttachmentToolDependencies;
  return { run: agentAttachmentTool(dependencies, turn), search, read };
}

it("searches with the checked query and points to reading", async () => {
  const { run, search } = setup({ found: { hits: [{ id: 1 }], total: 1 } });

  const result = await run(
    "suchen",
    "/work",
    {
      name: "n",
      art: "sprachnachricht",
      absender: "s",
      von: "2026-01-01",
      bis: "2026-02-01T10:00:00Z",
      stichwort: "k",
      anzahl: 5,
    },
    signal,
  );

  expect(search).toHaveBeenCalledWith("agent", "conv", {
    name: "n",
    kind: "voice",
    sender: "s",
    since: "2026-01-01",
    until: "2026-02-01T10:00:00Z",
    keyword: "k",
    limit: 5,
  });
  expect(result.ok).toBe(true);
  expect(result.error).toBeNull();
  const parsed = JSON.parse(result.result ?? "") as {
    gesamt: number;
    hinweis: string;
  };
  expect(parsed.gesamt).toBe(1);
  expect(parsed.hinweis).toContain("anhang_lesen");
});

it("searches without a query and hints at more hits", async () => {
  const { run, search } = setup({ found: { hits: [{}], total: 3 } });

  const result = await run("suchen", "/work", {}, signal);

  expect(search).toHaveBeenCalledWith("agent", "conv", {});
  expect(JSON.parse(result.result ?? "").hinweis).toContain("1 von 3");
});

it("reads an attachment without images", async () => {
  const { run, read } = setup({
    reading: { result: { text: "t" }, images: [] },
  });

  const result = await run(
    "lesen",
    "/work",
    { kennung: "abc-1", von: 1, bis: 2, blatt: "B", zeileAb: 3, bild: 4 },
    signal,
  );

  expect(read).toHaveBeenCalledWith(
    "agent",
    {
      conversationId: "conv",
      key: "abc-1",
      request: { from: 1, to: 2, sheet: "B", fromRow: 3, image: 4 },
    },
    true,
  );
  expect(JSON.parse(result.result ?? "")).toEqual({ text: "t" });
  expect(mocks.mkdir).not.toHaveBeenCalled();
});

it("writes the images of a reading into the working folder", async () => {
  const { run } = setup({
    reading: {
      result: { text: "t" },
      images: [
        { mimeType: "image/jpeg", data: Buffer.from("a"), label: "A" },
        { mimeType: "image/unknown", data: Buffer.from("b"), label: "B" },
      ],
    },
  });

  const result = await run(
    "lesen",
    "/work",
    { kennung: "sprachnachricht:x1" },
    signal,
  );

  const folder = path.join("/work", "anhaenge");
  const first = path.join(folder, "sprachnachricht-x1-1.jpg");
  const second = path.join(folder, "sprachnachricht-x1-2.png");
  expect(mocks.mkdir).toHaveBeenCalledWith(folder, {
    recursive: true,
    mode: 0o700,
  });
  expect(mocks.writeFile).toHaveBeenCalledWith(first, Buffer.from("a"), {
    mode: 0o600,
  });
  const parsed = JSON.parse(result.result ?? "") as {
    bilder: unknown[];
    bildHinweis: string;
  };
  expect(parsed.bilder).toEqual([
    { datei: first, was: "A" },
    { datei: second, was: "B" },
  ]);
  expect(parsed.bildHinweis).toContain("Bilddatei");
});

it("shows the model at most four images inline", async () => {
  const { run } = setup({
    reading: {
      result: {},
      images: Array.from({ length: 5 }, (_, index) => ({
        mimeType: "image/png",
        data: Buffer.from(`i${index}`),
        label: `L${index}`,
      })),
    },
  });

  const result = await run(
    "lesen",
    "/work",
    { kennung: "sprachnachricht:x1" },
    signal,
  );

  expect(result.error).toBeNull();
  expect(result.views).toEqual(
    ["i0", "i1", "i2", "i3"].map((name) => ({
      mimeType: "image/png",
      data: Buffer.from(name).toString("base64"),
    })),
  );
});

it("explains a refused access when the agent is no member", async () => {
  const { run } = setup({ error: new ConversationError("not_found") });

  const result = await run("suchen", "/work", {}, signal);

  expect(result).toMatchObject({
    ok: false,
    error: "ATTACHMENT_ACCESS_DENIED",
  });
});

it("logs other failures and reports an unreadable attachment", async () => {
  mocks.logged.mockClear();
  const failure = new Error("boom");

  const other = await setup({ error: failure }).run(
    "lesen",
    "/w",
    { kennung: "a" },
    signal,
  );
  const invalid = await setup({}).run("suchen", "/w", { unknown: 1 }, signal);
  const conversation = await setup({
    error: new ConversationError("invalid"),
  }).run("suchen", "/w", {}, signal);

  for (const result of [other, invalid, conversation])
    expect(result).toMatchObject({
      ok: false,
      error: "ATTACHMENT_READ_FAILED",
    });
  expect(mocks.logged).toHaveBeenCalledWith("AgentAttachmentTool", failure);
  expect(mocks.logged).toHaveBeenCalledTimes(3);
});

it("does not run after the round was aborted", async () => {
  const controller = new AbortController();
  controller.abort();

  await expect(
    setup({}).run("suchen", "/w", {}, controller.signal),
  ).rejects.toBeDefined();
});
