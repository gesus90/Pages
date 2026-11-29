import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  PlanBridgeRpcError,
  answerPlanBridgeMessage,
} from "./PlanBridgeProtocol";

import type {
  PlanBridgeHandlers,
  PlanBridgeResponse,
} from "./PlanBridgeProtocol";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function handlers(
  overrides: Partial<PlanBridgeHandlers> = {},
): PlanBridgeHandlers {
  return {
    list: vi.fn(async () => []),
    call: vi.fn(async () => ({
      content: [{ type: "text", text: "ok" }] as const,
    })),
    ...overrides,
  };
}

function send(
  message: unknown,
  bridge = handlers(),
): Promise<PlanBridgeResponse> {
  return answerPlanBridgeMessage(JSON.stringify(message), bridge);
}

function request(method: string, params?: unknown, id: unknown = 1): unknown {
  return { jsonrpc: "2.0", id, method, params };
}

describe("answerPlanBridgeMessage", () => {
  beforeEach(() => {
    vi.mocked(logCaughtError).mockClear();
  });

  it("rejects unparsable bodies and non-request values", async () => {
    expect((await answerPlanBridgeMessage("{", handlers())).body).toMatchObject(
      {
        error: { code: -32700 },
      },
    );
    expect(await send([1])).toMatchObject({ status: 400 });
    expect(await send({ jsonrpc: "1.0" })).toMatchObject({ status: 400 });
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("accepts notifications and responses without content", async () => {
    expect(await send({ jsonrpc: "2.0", method: "notify" })).toEqual({
      status: 202,
      body: null,
    });
    expect(await send({ jsonrpc: "2.0", id: 1, result: {} })).toEqual({
      status: 202,
      body: null,
    });
  });

  it("initializes with the requested or the newest protocol version", async () => {
    const known = await send(
      request("initialize", { protocolVersion: "2024-11-05" }),
    );
    expect(known.sessionId).toBeTypeOf("string");
    expect(known.body).toMatchObject({
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "pages-plan" },
      },
    });
    const unknown = await send(request("initialize", "nope"));
    expect(unknown.body).toMatchObject({
      result: { protocolVersion: "2025-06-18" },
    });
    const named = await send(
      request("initialize"),
      handlers({ serverName: "custom" }),
    );
    expect(named.body).toMatchObject({
      result: { serverInfo: { name: "custom" } },
    });
  });

  it("answers ping, tools/list and unknown methods", async () => {
    expect((await send(request("ping", undefined, "a"))).body).toMatchObject({
      id: "a",
      result: {},
    });
    expect((await send(request("tools/list"))).body).toMatchObject({
      result: { tools: [] },
    });
    expect((await send(request("other"))).body).toMatchObject({
      error: { code: -32601 },
    });
  });

  it("calls tools with default or given arguments", async () => {
    const bridge = handlers();
    await send(request("tools/call", { name: "tool" }), bridge);
    expect(bridge.call).toHaveBeenCalledWith("tool", {});
    await send(
      request("tools/call", { name: "tool", arguments: { a: 1 } }),
      bridge,
    );
    expect(bridge.call).toHaveBeenLastCalledWith("tool", { a: 1 });
  });

  it("refuses malformed tool calls", async () => {
    for (const params of [
      undefined,
      { name: 1 },
      { name: "tool", arguments: [] },
    ])
      expect((await send(request("tools/call", params))).body).toMatchObject({
        error: { code: -32602 },
      });
  });

  it("maps handler errors to fixed answers", async () => {
    const rpc = handlers({
      list: async () => {
        throw new PlanBridgeRpcError(-32001, "Denied");
      },
    });
    expect((await send(request("tools/list"), rpc)).body).toMatchObject({
      error: { code: -32001, message: "Denied" },
    });
    const broken = handlers({
      list: async () => {
        throw new Error("secret");
      },
    });
    expect((await send(request("tools/list"), broken)).body).toMatchObject({
      error: { code: -32603, message: "Internal error" },
    });
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });
});
