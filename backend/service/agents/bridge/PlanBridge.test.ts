import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { logCaughtError, logDiagnostic } from "@/backend/logging/Logger";

import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { PLAN_BRIDGE_MAXIMUM_BODY, PlanBridge } from "./PlanBridge";

import type { Mock } from "vitest";
import type { PlanBridgeRequest } from "./PlanBridge";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

const BEARER = "A".repeat(43);
const TOKEN = "step-token";

interface Parts {
  readonly bridge: PlanBridge;
  readonly handle: Mock<
    (token: string, request: { operation: string }) => Promise<unknown>
  >;
  readonly verify: Mock<(token: string) => Promise<unknown>>;
  readonly resolve: Mock<(bearer: string) => Promise<string | null>>;
}

function create(
  allowed: readonly string[] = [
    "projects.names.list",
    "wiki.page.create",
    "plans.delete",
    "plans.templates.delete",
    "automations.delete",
    "ticket.delete",
  ],
): Parts {
  const handle: Parts["handle"] = vi.fn(
    async (token: string, request: { operation: string }): Promise<unknown> =>
      request.operation === "verify"
        ? { tools: allowed }
        : { result: { ok: true } },
  );
  const verify: Parts["verify"] = vi.fn(async (): Promise<unknown> => ({
    run: { id: "run" },
  }));
  const resolve: Parts["resolve"] = vi.fn(async () => TOKEN);
  const api = { handle, verify };
  const grants = { resolve };
  const bridge = new PlanBridge(api as never, grants);
  return { bridge, handle, verify, resolve };
}

function post(
  message: unknown,
  overrides: Partial<PlanBridgeRequest> = {},
): PlanBridgeRequest {
  return {
    method: "POST",
    authorization: `Bearer ${BEARER}`,
    readBody: async () => JSON.stringify(message),
    ...overrides,
  };
}

function rpc(method: string, params?: unknown): unknown {
  return { jsonrpc: "2.0", id: 1, method, params };
}

function toolCall(name: string, args?: unknown): unknown {
  return rpc("tools/call", { name, arguments: args });
}

describe("PlanBridge transport", () => {
  beforeEach(() => {
    vi.mocked(logCaughtError).mockClear();
    vi.mocked(logDiagnostic).mockClear();
  });

  it("answers GET with 405 and unknown methods after authorization", async () => {
    const { bridge } = create();
    expect(await bridge.handle(post(null, { method: "GET" }))).toEqual({
      status: 405,
      body: null,
    });
    expect(await bridge.handle(post(null, { method: "PUT" }))).toEqual({
      status: 405,
      body: null,
    });
    expect(await bridge.handle(post(null, { method: "DELETE" }))).toEqual({
      status: 200,
      body: null,
    });
  });

  it("refuses a missing, malformed, unknown or non-step bearer", async () => {
    const { bridge, resolve, verify } = create();
    expect(
      (await bridge.handle(post(null, { authorization: null }))).status,
    ).toBe(401);
    expect(
      (await bridge.handle(post(null, { authorization: "Bearer short" })))
        .status,
    ).toBe(401);
    resolve.mockResolvedValueOnce(null);
    expect((await bridge.handle(post(null))).status).toBe(401);
    verify.mockResolvedValueOnce({});
    expect((await bridge.handle(post(null))).status).toBe(401);
    verify.mockRejectedValueOnce(new McpAuthorizationError("bad"));
    expect((await bridge.handle(post(null))).status).toBe(401);
  });

  it("rethrows a verification fault", async () => {
    const { bridge, verify } = create();
    verify.mockRejectedValueOnce(new Error("down"));
    await expect(bridge.handle(post(null))).rejects.toThrow("down");
  });

  it("refuses a body that is missing or too large", async () => {
    const { bridge } = create();
    expect(
      (await bridge.handle(post(null, { readBody: async () => null }))).status,
    ).toBe(413);
    const large = "x".repeat(PLAN_BRIDGE_MAXIMUM_BODY + 1);
    expect(
      (await bridge.handle(post(null, { readBody: async () => large }))).status,
    ).toBe(413);
  });
});

describe("PlanBridge tools list", () => {
  it("lists the project names tool and the allowed catalog tools", async () => {
    const { bridge } = create();
    const response = await bridge.handle(post(rpc("tools/list")));
    const tools = (response.body as { result: { tools: { name: string }[] } })
      .result.tools;
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["list_project_names", "delete_plan"]),
    );
  });

  it("omits the project names tool when it is not allowed", async () => {
    const { bridge } = create(["wiki.page.create"]);
    const response = await bridge.handle(post(rpc("tools/list")));
    const tools = (response.body as { result: { tools: { name: string }[] } })
      .result.tools;
    expect(tools.map((tool) => tool.name)).not.toContain("list_project_names");
  });

  it("fails closed when the verification answer carries no tools", async () => {
    const { bridge, handle } = create();
    handle.mockResolvedValueOnce({});
    const response = await bridge.handle(post(rpc("tools/list")));
    expect(response.body).toMatchObject({
      error: { message: "Pages authorization failed." },
    });
    handle.mockRejectedValueOnce(new Error("boom"));
    await bridge.handle(post(rpc("tools/list")));
    expect(logCaughtError).toHaveBeenCalledWith(
      "PlanBridge",
      expect.any(Error),
    );
  });
});

describe("PlanBridge tool calls", () => {
  it("runs a catalog tool and adds the notice", async () => {
    const { bridge, handle } = create();
    handle.mockImplementation(async (token, request) =>
      request.operation === "verify"
        ? { tools: ["wiki.page.create"] }
        : { result: { ok: true }, notice: "hint" },
    );
    const response = await bridge.handle(
      post(toolCall("create_wiki_page", { title: "t" })),
    );
    const text = (response.body as { result: { content: { text: string }[] } })
      .result.content[0]?.text;
    expect(JSON.parse(text ?? "")).toEqual({ ok: true, notice: "hint" });
  });

  it("keeps array results without a notice", async () => {
    const { bridge, handle } = create();
    handle.mockImplementation(async (token, request) =>
      request.operation === "verify"
        ? { tools: ["wiki.page.create"] }
        : { result: [1], notice: "hint" },
    );
    const response = await bridge.handle(post(toolCall("create_wiki_page")));
    const text = (response.body as { result: { content: { text: string }[] } })
      .result.content[0]?.text;
    expect(JSON.parse(text ?? "")).toEqual([1]);
  });

  it("refuses a tool the step may not use", async () => {
    const { bridge } = create(["projects.names.list"]);
    const response = await bridge.handle(post(toolCall("create_wiki_page")));
    expect(response.body).toMatchObject({ error: { code: -32603 } });
  });

  it("refuses an unknown tool", async () => {
    const { bridge } = create();
    const response = await bridge.handle(post(toolCall("nope")));
    expect(response.body).toMatchObject({
      error: { code: -32602, message: "Unknown tool." },
    });
  });

  it("lists project names and refuses arguments", async () => {
    const { bridge, handle } = create();
    handle.mockImplementation(async (token, request) =>
      request.operation === "verify"
        ? { tools: ["projects.names.list"] }
        : { projectNames: ["A"] },
    );
    const response = await bridge.handle(post(toolCall("list_project_names")));
    expect(response.body).toMatchObject({
      result: { content: [{ text: JSON.stringify(["A"]) }] },
    });
    const refused = await bridge.handle(
      post(toolCall("list_project_names", { a: 1 })),
    );
    expect(refused.body).toMatchObject({
      error: { message: "This tool takes no arguments." },
    });
  });

  it("fails closed when the project names answer is wrong or throws", async () => {
    const { bridge, handle } = create();
    handle.mockImplementation(async (token, request) =>
      request.operation === "verify" ? { tools: [] } : {},
    );
    const wrong = await bridge.handle(post(toolCall("list_project_names")));
    expect(wrong.body).toMatchObject({ error: { code: -32603 } });
    handle.mockImplementation(async (token, request) => {
      if (request.operation === "verify") return { tools: [] };
      throw new Error("db");
    });
    const thrown = await bridge.handle(post(toolCall("list_project_names")));
    expect(thrown.body).toMatchObject({ error: { code: -32603 } });
  });
});

describe("PlanBridge operation refusals", () => {
  function refuse(name: string, args: unknown = {}): Promise<unknown> {
    return create()
      .bridge.handle(post(toolCall(name, args)))
      .then((r) => r.body);
  }

  it("never deletes plans or templates and refuses confirmed automation deletion", async () => {
    for (const [name, args] of [
      ["delete_plan", {}],
      ["delete_plan_template", {}],
      ["delete_automation", { confirmed: true }],
    ] as const)
      expect(await refuse(name, args)).toMatchObject({
        result: {
          isError: true,
          content: [{ text: '{"code":"CONFIRMATION_REQUIRED"}' }],
        },
      });
  });

  it("passes an unconfirmed automation deletion through", async () => {
    expect(
      await refuse("delete_automation", { confirmed: false }),
    ).toMatchObject({
      result: { content: [{ text: '{"ok":true}' }] },
    });
  });

  it("refuses an oversized request", async () => {
    expect(
      await refuse("delete_ticket", {
        content: "x".repeat(PAGES_AGENT_LIMITS.requestBytes),
      }),
    ).toMatchObject({ result: { isError: true } });
  });

  it("fails closed when the operation answer is not an object", async () => {
    const { bridge, handle } = create();
    for (const answer of [{}, { result: "text" }, { result: null }]) {
      handle.mockImplementation(async (token, request) =>
        request.operation === "verify"
          ? { tools: ["wiki.page.create"] }
          : answer,
      );
      const response = await bridge.handle(post(toolCall("create_wiki_page")));
      expect(response.body).toMatchObject({ error: { code: -32603 } });
    }
    expect(logDiagnostic).toHaveBeenCalled();
  });

  it("maps business errors to whitelisted results", async () => {
    const { bridge, handle } = create();
    const failWith = (error: Error): void => {
      handle.mockImplementation(async (token, request) => {
        if (request.operation === "verify")
          return { tools: ["wiki.page.create"] };
        throw error;
      });
    };
    failWith(new AgentOperationError("NOT_FOUND"));
    expect(
      (await bridge.handle(post(toolCall("create_wiki_page")))).body,
    ).toMatchObject({
      result: {
        isError: true,
        content: [
          {
            text: '{"code":"NOT_FOUND","message":"Not found or no access."}',
          },
        ],
      },
    });
    failWith(new AgentOperationError("CONFLICT", { currentRevision: 2 }));
    expect(
      (await bridge.handle(post(toolCall("create_wiki_page")))).body,
    ).toMatchObject({
      result: {
        content: [
          {
            text: '{"code":"CONFLICT","details":{"currentRevision":2}}',
          },
        ],
      },
    });
    failWith(new AgentOperationError("AMBIGUOUS", "bad" as never));
    expect(
      (await bridge.handle(post(toolCall("create_wiki_page")))).body,
    ).toMatchObject({
      error: { code: -32603 },
    });
    failWith(new Error("raw"));
    expect(
      (await bridge.handle(post(toolCall("create_wiki_page")))).body,
    ).toMatchObject({
      error: { code: -32603 },
    });
  });
});
