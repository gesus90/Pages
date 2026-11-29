import { beforeEach, expect, it, vi } from "vitest";

import { PicaAdminError } from "../admin/PicaAdminContracts";

import { AGENT_WEB_TOOLS, readPublicWebPage } from "./AgentWebTools";

import type { AgentWebPage } from "./AgentWebTools";
import type {
  AgentToolkitJob,
  AgentToolkitTool,
} from "./AgentToolkitContracts";
import type { PicaToolOutcome } from "../PicaToolSchemas";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";

const network = vi.hoisted(() => ({
  publicBrowserUrl: vi.fn((address: string) => new URL(address)),
  readPublicPage: vi.fn(),
}));
const logging = vi.hoisted(() => ({ logCaughtError: vi.fn() }));

vi.mock("../admin/PicaBrowserNetwork", () => network);
vi.mock("@/backend/logging/Logger", () => logging);

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const signal = new AbortController().signal;
const context = doubleOf<RuntimeExecutionContext>({ signal });

function pageOf(overrides: Partial<AgentWebPage> = {}): AgentWebPage {
  return {
    body: Buffer.from("<head><title>T</title></head><p>Hello</p>"),
    contentType: "text/html; charset=utf-8",
    status: 200,
    ...overrides,
  };
}

function jobOf(
  readPage: (address: string, signal: AbortSignal) => Promise<AgentWebPage>,
): AgentToolkitJob {
  return doubleOf<AgentToolkitJob>({ readPage });
}

function toolOf(id: string): AgentToolkitTool {
  const tool = AGENT_WEB_TOOLS.find((candidate) => candidate.id === id);
  if (!tool) throw new Error(`missing tool ${id}`);
  return tool;
}

beforeEach(() => {
  network.publicBrowserUrl.mockImplementation(
    (address: string) => new URL(address),
  );
});

it("reads a public page through the restricted network layer", async () => {
  const page = pageOf();
  network.readPublicPage.mockResolvedValue(page);

  await expect(readPublicWebPage("https://a.example/", signal)).resolves.toBe(
    page,
  );

  expect(network.readPublicPage).toHaveBeenCalledWith({
    url: new URL("https://a.example/"),
    signal,
  });
});

it("fetches an HTML page as readable text", async () => {
  const readPage = vi.fn(async () => pageOf());

  const outcome = await toolOf("web_abrufen").execute(
    { url: "https://a.example/" },
    jobOf(readPage),
    context,
  );

  expect(readPage).toHaveBeenCalledWith("https://a.example/", signal);
  expect(outcome.ok).toBe(true);
  expect(JSON.parse(outcome.result ?? "")).toMatchObject({
    status: 200,
    title: "T",
    text: "Hello",
    isTruncated: false,
  });
});

it("fetches plain text and truncates it", async () => {
  const body = Buffer.from("x".repeat(600));
  const readPage = async (): Promise<AgentWebPage> =>
    pageOf({ body, contentType: "text/plain" });

  const outcome = await toolOf("web_abrufen").execute(
    { url: "https://a.example/", maxCharacters: 500 },
    jobOf(readPage),
    context,
  );

  expect(JSON.parse(outcome.result ?? "")).toMatchObject({
    title: null,
    isTruncated: true,
  });
});

it("refuses a page that is not text", async () => {
  const readPage = async (): Promise<AgentWebPage> =>
    pageOf({ contentType: "image/png" });

  const outcome = await toolOf("web_abrufen").execute(
    { url: "https://a.example/" },
    jobOf(readPage),
    context,
  );

  expect(outcome).toMatchObject({ ok: false, error: "NOT_TEXT" });
});

it("turns refused addresses and failed requests into refusals", async () => {
  const fetchWith = (failure: unknown): Promise<PicaToolOutcome> =>
    toolOf("web_abrufen").execute(
      { url: "https://a.example/" },
      jobOf(async () => Promise.reject(failure)),
      context,
    );

  await expect(
    fetchWith(new PicaAdminError("URL_DENIED_X")),
  ).resolves.toMatchObject({ error: "URL_DENIED_X" });
  await expect(fetchWith(new TypeError("bad"))).resolves.toMatchObject({
    error: "URL_DENIED",
  });
  await expect(fetchWith(new Error("boom"))).resolves.toMatchObject({
    error: "FETCH_FAILED",
  });
  expect(logging.logCaughtError).toHaveBeenCalledWith(
    "AgentWebTools",
    expect.any(Error),
  );
  const abort = Object.assign(new Error("stop"), { name: "AbortError" });
  await expect(fetchWith(abort)).rejects.toBe(abort);
});

it("searches the web with the default and a given limit", async () => {
  const html =
    '<div class="result"><a class="result__a" href="https://a.example/">A</a></div>' +
    '<div class="result"><a class="result__a" href="https://b.example/">B</a></div>';
  const readPage = vi.fn(async () => pageOf({ body: Buffer.from(html) }));

  const first = await toolOf("web_suchen").execute(
    { query: "a b" },
    jobOf(readPage),
    context,
  );
  const second = await toolOf("web_suchen").execute(
    { query: "a b", limit: 1 },
    jobOf(readPage),
    context,
  );

  expect(readPage).toHaveBeenCalledWith(
    "https://html.duckduckgo.com/html/?q=a%20b",
    signal,
  );
  expect(JSON.parse(first.result ?? "").results).toHaveLength(2);
  expect(JSON.parse(second.result ?? "").results).toHaveLength(1);
});

it("refuses when the search page fails", async () => {
  const outcome = await toolOf("web_suchen").execute(
    { query: "x" },
    jobOf(async () => pageOf({ status: 503 })),
    context,
  );

  expect(outcome).toMatchObject({ ok: false, error: "SEARCH_FAILED" });
});
