import { expect, it, vi } from "vitest";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

import { ANTIGRAVITY_ALWAYS_LOAD } from "@/backend/agents/acp/AntigravityAcpLaunch";

import { PicaBridge } from "./PicaBridge";

import type { Mock } from "vitest";
import type {
  PicaBridgeOwner,
  PicaBridgeRequest,
  PicaBridgeResponse,
  PicaBridgeTurn,
} from "./PicaBridge";

const URL = "http://localhost/bridge";
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64");
const OK_OUTPUT = { ok: true, result: '{"a":1}', error: null };

function asType<T>(value: unknown): T {
  return value as T;
}

function fixtureOf(): {
  readonly bridge: PicaBridge;
  readonly owner: PicaBridgeOwner;
  readonly lease: ReturnType<PicaBridge["open"]>;
  readonly turn: PicaBridgeTurn;
  readonly invoke: Mock<() => Promise<unknown>>;
} {
  const invoke: Mock<() => Promise<unknown>> = vi.fn(() =>
    Promise.resolve({ isValid: true, output: OK_OUTPUT }),
  );
  const owner = asType<PicaBridgeOwner>({
    jobId: "job-1",
    userId: "user-1",
    sessionId: "session-1",
    catalog: [
      { id: "wiki_page_create", description: "Creates.", inputSchema: {} },
    ],
    onTool: vi.fn(),
    onImages: vi.fn(() =>
      Promise.resolve({ attachments: [], rollback: vi.fn() }),
    ),
  });
  const turn = asType<PicaBridgeTurn>({
    id: "turn-1",
    answerTurn: 2,
    tools: { accessOf: () => "member", invoke },
    context: {
      runId: "job-1",
      userId: "user-1",
      sessionId: "session-1",
      signal: new AbortController().signal,
      authorize: () => Promise.resolve(),
    },
  });
  const bridge = new PicaBridge(URL);
  return { bridge, owner, lease: bridge.open(owner), turn, invoke };
}

function requestOf(authorization: string, body: string): PicaBridgeRequest {
  return {
    method: "POST",
    authorization,
    readBody: () => Promise.resolve(body),
  };
}

function rpc(method: string, params?: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
}

it("hands the images a tool read to an MCP call as image content", async () => {
  const { bridge, lease, invoke, turn } = fixtureOf();
  const mcp = lease.openMcp();
  lease.setTurn(turn);
  const view = { mimeType: "image/png", data: PNG };
  const call = rpc("tools/call", { name: "t", arguments: {} });
  const send = (): Promise<PicaBridgeResponse> =>
    bridge.handle(requestOf(mcp.authorization, call));
  invoke.mockResolvedValueOnce({
    isValid: true,
    output: { ...OK_OUTPUT, views: [view] },
  });
  expect(JSON.stringify((await send()).body)).toContain(
    JSON.stringify({ type: "image", data: PNG, mimeType: "image/png" }),
  );
  invoke.mockResolvedValueOnce({
    isValid: true,
    output: { ...OK_OUTPUT, views: [] },
  });
  expect(JSON.stringify((await send()).body)).not.toContain('"image"');
});

it("names the input schema in the refusal of invalid arguments over MCP", async () => {
  const { bridge, lease, invoke, turn } = fixtureOf();
  const mcp = lease.openMcp();
  lease.setTurn(turn);
  invoke.mockResolvedValue({ isValid: false });
  const refuse = async (name: string): Promise<string> =>
    JSON.stringify(
      (
        await bridge.handle(
          requestOf(
            mcp.authorization,
            rpc("tools/call", { name, arguments: {} }),
          ),
        )
      ).body,
    );
  expect(await refuse("wiki_page_create")).toContain("inputSchema");
  expect(await refuse("unlisted_tool")).not.toContain("inputSchema");
});

it("declares the tools of the conversation up front over MCP", async () => {
  const { bridge, owner } = fixtureOf();
  const catalog = asType<PicaBridgeOwner["catalog"]>([
    { id: "wiki_page_create", description: "Creates.", inputSchema: {} },
    { id: "anhang_lesen", description: "Reads.", inputSchema: {} },
  ]);
  const mcp = bridge.open({ ...owner, catalog }).openMcp();
  const list = await bridge.handle(
    requestOf(mcp.authorization, rpc("tools/list")),
  );
  const { tools } = asType<{ result: { tools: Record<string, unknown>[] } }>(
    list.body,
  ).result;
  const [created, attachment] = tools;
  expect(created).not.toHaveProperty("_meta");
  expect(attachment._meta).toEqual({ [ANTIGRAVITY_ALWAYS_LOAD]: true });
});
