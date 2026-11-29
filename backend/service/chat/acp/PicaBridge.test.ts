import { expect, it, vi } from "vitest";

const logs = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => logs);

import { RuntimeToolDeniedError } from "@/backend/agents/runtime/RuntimeToolRegistry";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { ChatError } from "@/backend/error/ChatErrors";

import { PICA_BRIDGE_MAXIMUM_BODY, PicaBridge } from "./PicaBridge";

import type { Mock } from "vitest";
import type {
  PicaBridgeLease,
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

interface ToolContext {
  readonly authorize: () => Promise<void>;
  readonly signal: AbortSignal;
}

type InvokeMock = Mock<
  (name: string, input: unknown, context: ToolContext) => Promise<unknown>
>;

interface Fixture {
  readonly bridge: PicaBridge;
  readonly owner: PicaBridgeOwner;
  readonly lease: PicaBridgeLease;
  readonly turn: PicaBridgeTurn;
  readonly controller: AbortController;
  readonly invoke: InvokeMock;
  readonly authorize: Mock<() => Promise<void>>;
  readonly onTool: Mock<(event: unknown) => void>;
  readonly onImages: Mock<() => Promise<unknown>>;
}

function turnOf(
  invoke: InvokeMock,
  authorize: Mock<() => Promise<void>>,
  controller: AbortController,
  overrides: Partial<PicaBridgeTurn> = {},
): PicaBridgeTurn {
  return asType<PicaBridgeTurn>({
    id: "turn-1",
    answerTurn: 2,
    tools: {
      accessOf: (name: string) =>
        name === "admin_tool" ? "administrator" : "member",
      invoke,
    },
    context: {
      runId: "job-1",
      userId: "user-1",
      sessionId: "session-1",
      signal: controller.signal,
      authorize,
    },
    ...overrides,
  });
}

function fixtureOf(): Fixture {
  const controller = new AbortController();
  const invoke: InvokeMock = vi.fn(() =>
    Promise.resolve({ isValid: true, output: OK_OUTPUT }),
  );
  const authorize: Mock<() => Promise<void>> = vi.fn(() => Promise.resolve());
  const onTool: Mock<(event: unknown) => void> = vi.fn();
  const onImages: Mock<() => Promise<unknown>> = vi.fn(() =>
    Promise.resolve({ attachments: [{ id: "att" }], rollback: vi.fn() }),
  );
  const owner = asType<PicaBridgeOwner>({
    jobId: "job-1",
    userId: "user-1",
    sessionId: "session-1",
    catalog: [
      {
        id: "wiki_page_create",
        description: "Creates a page.",
        inputSchema: {},
      },
    ],
    onTool,
    onImages,
  });
  const bridge = new PicaBridge(URL);
  return {
    bridge,
    owner,
    lease: bridge.open(owner),
    turn: turnOf(invoke, authorize, controller),
    controller,
    invoke,
    authorize,
    onTool,
    onImages,
  };
}

function activeOf(): Fixture & { readonly auth: string } {
  const fixture = fixtureOf();
  const descriptor = fixture.lease.setTurn(fixture.turn);
  return { ...fixture, auth: descriptor?.authorization ?? "" };
}

function requestOf(
  authorization: string | null,
  body: string | null,
  overrides: Partial<PicaBridgeRequest> = {},
): PicaBridgeRequest {
  return {
    method: "POST",
    authorization,
    readBody: () => Promise.resolve(body),
    ...overrides,
  };
}

function callBody(name: string, args?: unknown, action = "call"): string {
  return JSON.stringify({ action, name, arguments: args });
}

function rpc(method: string, params?: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
}

it("refuses a credential for a missing or foreign turn", () => {
  const { lease, controller, invoke, authorize } = fixtureOf();
  const make = (
    overrides: Partial<PicaBridgeTurn["context"]>,
  ): PicaBridgeTurn =>
    asType<PicaBridgeTurn>({
      ...turnOf(invoke, authorize, controller),
      context: {
        ...turnOf(invoke, authorize, controller).context,
        ...overrides,
      },
    });
  expect(lease.setTurn(null)).toBeNull();
  expect(lease.setTurn(make({ runId: "other" }))).toBeNull();
  expect(lease.setTurn(make({ userId: "other" }))).toBeNull();
  expect(lease.setTurn(make({ sessionId: "other" }))).toBeNull();
  const base = turnOf(invoke, authorize, controller);
  expect(lease.setTurn({ ...base, id: "" })).toBeNull();
  expect(lease.setTurn({ ...base, answerTurn: 1.5 })).toBeNull();
  expect(lease.setTurn({ ...base, answerTurn: 0 })).toBeNull();
  const aborted = new AbortController();
  aborted.abort();
  expect(lease.setTurn(make({ signal: aborted.signal }))).toBeNull();
  expect(lease.setTurn(base)?.url).toBe(URL);
});

it("activates only the outstanding reservation of the same turn", async () => {
  const { bridge, lease, turn, controller, invoke, authorize } = fixtureOf();
  expect(lease.activateTurn(turn)).toBe(false);
  const descriptor = lease.reserveTurn(turn);
  const request = requestOf(descriptor?.authorization ?? null, callBody("x"));
  await expect(bridge.handle(request)).resolves.toEqual({
    status: 409,
    body: { error: "TURN_PENDING" },
  });
  const other = turnOf(invoke, authorize, controller, { id: "turn-2" });
  expect(lease.activateTurn(other)).toBe(false);
  const aborted = new AbortController();
  aborted.abort();
  const dead = turnOf(invoke, authorize, aborted);
  expect(lease.activateTurn({ ...dead, id: "turn-1" })).toBe(false);
  expect(lease.activateTurn(turn)).toBe(true);
  expect(lease.activateTurn(turn)).toBe(false);
  await expect(bridge.handle(request)).resolves.toMatchObject({ status: 200 });
});

it("answers 401, 405, 413, 400 and the catalog", async () => {
  const { bridge, auth, lease } = activeOf();
  const handle = (r: PicaBridgeRequest): Promise<PicaBridgeResponse> =>
    bridge.handle(r);
  await expect(handle(requestOf(null, "{}"))).resolves.toMatchObject({
    status: 401,
  });
  await expect(handle(requestOf("Bearer nope", "{}"))).resolves.toMatchObject({
    status: 401,
  });
  await expect(
    handle(requestOf(auth, "{}", { method: "GET" })),
  ).resolves.toMatchObject({ status: 405 });
  await expect(handle(requestOf(auth, null))).resolves.toMatchObject({
    status: 413,
  });
  const huge = "x".repeat(PICA_BRIDGE_MAXIMUM_BODY + 1);
  await expect(handle(requestOf(auth, huge))).resolves.toMatchObject({
    status: 413,
  });
  await expect(handle(requestOf(auth, "not json"))).resolves.toMatchObject({
    status: 400,
  });
  await expect(handle(requestOf(auth, "[1]"))).resolves.toMatchObject({
    status: 400,
  });
  await expect(
    handle(requestOf(auth, '{"action":"x"}')),
  ).resolves.toMatchObject({ status: 400 });
  await expect(
    handle(requestOf(auth, '{"action":"call","name":1}')),
  ).resolves.toMatchObject({ status: 400 });
  await expect(
    handle(requestOf(auth, '{"action":"catalog"}')),
  ).resolves.toMatchObject({
    status: 200,
    body: { tools: [{ id: "wiki_page_create" }] },
  });
  const revoking = requestOf(auth, callBody("x"), {
    readBody: () => {
      lease.close();
      return Promise.resolve(callBody("x"));
    },
  });
  await expect(handle(revoking)).resolves.toMatchObject({ status: 401 });
  const fresh = activeOf();
  fresh.controller.abort();
  await expect(
    fresh.bridge.handle(requestOf(fresh.auth, "{}")),
  ).resolves.toMatchObject({ status: 401 });
});

it("validates native calls strictly", async () => {
  const { bridge, auth, invoke } = activeOf();
  const handle = (body: string): Promise<PicaBridgeResponse> =>
    bridge.handle(requestOf(auth, body));
  await expect(
    handle(callBody("bad name!", {}, "native_call")),
  ).resolves.toMatchObject({ status: 400 });
  await expect(
    handle(JSON.stringify({ action: "native_call", name: "ok", extra: 1 })),
  ).resolves.toMatchObject({ status: 400 });
  await expect(
    handle(JSON.stringify({ action: "native_call", name: "ok" })),
  ).resolves.toMatchObject({ status: 200 });
  expect(invoke).toHaveBeenCalledWith("ok", {}, expect.anything());
});

it("runs a call, reports it and stages no images for it", async () => {
  const { bridge, auth, onTool, invoke, authorize } = activeOf();
  const response = await bridge.handle(
    requestOf(auth, callBody("tool_a", { q: 1 })),
  );
  expect(response).toEqual({ status: 200, body: OK_OUTPUT });
  expect(onTool).toHaveBeenCalledTimes(2);
  expect(onTool.mock.calls[0]?.[0]).toMatchObject({
    status: "running",
    turn: 2,
    tool: "tool_a",
  });
  expect(onTool.mock.calls[1]?.[0]).toMatchObject({
    status: "completed",
    error: null,
  });
  const context = invoke.mock.calls[0]?.[2] as {
    authorize: () => Promise<void>;
    signal: AbortSignal;
  };
  await context.authorize();
  expect(authorize).toHaveBeenCalledTimes(1);
});

it("marks privileged calls and reports failed outcomes", async () => {
  const { bridge, auth, onTool, invoke } = activeOf();
  invoke.mockResolvedValueOnce({
    isValid: true,
    output: { ok: false, result: null, error: "BROKEN" },
  });
  const response = await bridge.handle(requestOf(auth, callBody("admin_tool")));
  expect(response.body).toMatchObject({ ok: false, error: "BROKEN" });
  expect(onTool.mock.calls[0]?.[0]).toMatchObject({ isPrivileged: true });
  expect(onTool.mock.calls[1]?.[0]).toMatchObject({
    status: "failed",
    error: "BROKEN",
    isPrivileged: true,
  });
});

it("maps tool failures to stable error codes", async () => {
  const { bridge, auth, invoke } = activeOf();
  const run = async (name = "t"): Promise<unknown> =>
    (await bridge.handle(requestOf(auth, callBody(name)))).body;
  invoke.mockResolvedValueOnce(null);
  expect(await run()).toMatchObject({ error: "UNKNOWN_TOOL" });
  invoke.mockResolvedValueOnce({ isValid: false });
  expect(await run()).toMatchObject({ error: "INVALID_ARGUMENTS" });
  invoke.mockResolvedValueOnce({ isValid: true, output: { nope: 1 } });
  expect(await run()).toMatchObject({ error: "FAILED" });
  invoke.mockRejectedValueOnce(new RuntimeToolDeniedError("t"));
  expect(await run()).toMatchObject({ error: "ADMIN_REQUIRED" });
  invoke.mockRejectedValueOnce(new ChatError("accessDenied"));
  expect(await run()).toMatchObject({ error: "FORBIDDEN" });
  invoke.mockRejectedValueOnce(new ChatError("invalidInput"));
  expect(await run()).toMatchObject({ error: "FAILED" });
  invoke.mockRejectedValueOnce(new AgentExecutionError("invalidInput"));
  expect(await run()).toMatchObject({ error: "FAILED" });
});

it("discards a failure after the request signal aborted mid-call", async () => {
  const { bridge, auth, invoke } = activeOf();
  const request = new AbortController();
  invoke.mockImplementationOnce(() => {
    request.abort();
    return Promise.reject(new Error("stop"));
  });
  const response = await bridge.handle(
    requestOf(auth, callBody("t"), { signal: request.signal }),
  );
  expect(response.body).toMatchObject({ error: "TURN_INACTIVE" });
});

it("refuses oversized wiki content before the tool runs", async () => {
  const { bridge, auth, invoke } = activeOf();
  const run = async (name: string, args: unknown): Promise<unknown> =>
    (await bridge.handle(requestOf(auth, callBody(name, args)))).body;
  const big = "x".repeat(50_001);
  expect(await run("wiki_page_create", { content: big })).toMatchObject({
    ok: false,
    error: "INVALID_REQUEST",
  });
  expect(invoke).not.toHaveBeenCalled();
  expect(
    await run("wiki_page_set_content", { content: "short" }),
  ).toMatchObject({ ok: true });
  expect(await run("wiki_page_set_content", { content: 5 })).toMatchObject({
    ok: true,
  });
  expect(await run("wiki_page_set_content", [1])).toMatchObject({ ok: true });
  expect(await run("wiki_page_set_content", "text")).toMatchObject({
    ok: true,
  });
});

it("refuses a call whose lease closes before or during the call", async () => {
  const { bridge, auth, lease, onTool, invoke } = activeOf();
  onTool.mockImplementationOnce(() => lease.close());
  const first = await bridge.handle(requestOf(auth, callBody("t")));
  expect(first.body).toMatchObject({ error: "TURN_INACTIVE" });
  expect(invoke).not.toHaveBeenCalled();
  const second = activeOf();
  second.invoke.mockImplementationOnce(() => {
    second.lease.close();
    return Promise.resolve({ isValid: true, output: OK_OUTPUT });
  });
  const result = await second.bridge.handle(
    requestOf(second.auth, callBody("t")),
  );
  expect(result.body).toMatchObject({ error: "TURN_INACTIVE" });
  const aborted = new AbortController();
  aborted.abort();
  const third = activeOf();
  const refused = await third.bridge.handle(
    requestOf(third.auth, callBody("t"), { signal: aborted.signal }),
  );
  expect(refused.body).toMatchObject({ error: "TURN_INACTIVE" });
});

it("guards the authorization of a running tool", async () => {
  const { bridge, auth, lease, invoke } = activeOf();
  invoke.mockImplementationOnce(async (name, input, context) => {
    lease.close();
    await context.authorize();
    return { isValid: true, output: OK_OUTPUT };
  });
  const closed = await bridge.handle(requestOf(auth, callBody("t")));
  expect(closed.body).toMatchObject({ error: "TURN_INACTIVE" });
  const second = activeOf();
  second.authorize.mockImplementationOnce(() => {
    second.lease.close();
    return Promise.resolve();
  });
  second.invoke.mockImplementationOnce(async (name, input, context) => {
    await context.authorize();
    return { isValid: true, output: OK_OUTPUT };
  });
  const late = await second.bridge.handle(
    requestOf(second.auth, callBody("t")),
  );
  expect(late.body).toMatchObject({ error: "TURN_INACTIVE" });
  const third = activeOf();
  const request = new AbortController();
  third.invoke.mockImplementationOnce(async (name, input, context) => {
    request.abort();
    await context.authorize();
    return { isValid: true, output: OK_OUTPUT };
  });
  const aborted = await third.bridge.handle(
    requestOf(third.auth, callBody("t"), { signal: request.signal }),
  );
  expect(aborted.body).toMatchObject({ error: "TURN_INACTIVE" });
});

it("returns images of a native call and stages them for every call", async () => {
  const { bridge, auth, invoke, onImages } = activeOf();
  const image = { mimeType: "image/png", data: PNG };
  invoke.mockResolvedValue({
    isValid: true,
    output: { ...OK_OUTPUT, images: [image] },
  });
  const native = await bridge.handle(
    requestOf(auth, callBody("t", {}, "native_call")),
  );
  expect(native.body).toMatchObject({
    attachments: [{ id: "att" }],
    images: [image],
  });
  const plain = await bridge.handle(requestOf(auth, callBody("t")));
  expect(plain.body).not.toHaveProperty("images");
  expect(plain.body).toMatchObject({ attachments: [{ id: "att" }] });
  expect(onImages).toHaveBeenCalledWith(2, [image], expect.any(Function));
  invoke.mockResolvedValue({
    isValid: true,
    output: { ...OK_OUTPUT, images: [{ mimeType: "image/png", data: "AAAA" }] },
  });
  const invalid = await bridge.handle(
    requestOf(auth, callBody("t", {}, "native_call")),
  );
  expect(invalid.body).toMatchObject({ error: "IMAGE_INVALID" });
  invoke.mockResolvedValue({
    isValid: true,
    output: { ...OK_OUTPUT, images: [] },
  });
  const empty = await bridge.handle(
    requestOf(auth, callBody("t", {}, "native_call")),
  );
  expect(empty.body).toEqual(OK_OUTPUT);
});

it("reports image staging failures and rolls staged images back", async () => {
  const image = { mimeType: "image/png", data: PNG };
  const output = { isValid: true, output: { ...OK_OUTPUT, images: [image] } };
  const failing = activeOf();
  failing.invoke.mockResolvedValue(output);
  failing.onImages.mockRejectedValueOnce(new Error("stage"));
  const failed = await failing.bridge.handle(
    requestOf(failing.auth, callBody("t")),
  );
  expect(failed.body).toMatchObject({ error: "IMAGE_STAGING_FAILED" });

  const ended = activeOf();
  ended.invoke.mockResolvedValue(output);
  ended.onImages.mockImplementationOnce(() => {
    ended.lease.close();
    return Promise.reject(new Error("stage"));
  });
  const inactive = await ended.bridge.handle(
    requestOf(ended.auth, callBody("t")),
  );
  expect(inactive.body).toMatchObject({ error: "TURN_INACTIVE" });

  const rollback = vi.fn(() => Promise.resolve());
  const rolled = activeOf();
  rolled.invoke.mockResolvedValue(output);
  rolled.onImages.mockImplementationOnce(() => {
    rolled.lease.close();
    return Promise.resolve({ attachments: [], rollback });
  });
  const back = await rolled.bridge.handle(
    requestOf(rolled.auth, callBody("t")),
  );
  expect(back.body).toMatchObject({ error: "TURN_INACTIVE" });
  expect(rollback).toHaveBeenCalledTimes(1);

  const broken = activeOf();
  broken.invoke.mockResolvedValue(output);
  broken.onImages.mockImplementationOnce(() => {
    broken.lease.close();
    return Promise.resolve({
      attachments: [],
      rollback: () => Promise.reject(new Error("rb")),
    });
  });
  const lost = await broken.bridge.handle(
    requestOf(broken.auth, callBody("t")),
  );
  expect(lost.body).toMatchObject({ error: "IMAGE_ROLLBACK_FAILED" });

  const nothing = activeOf();
  nothing.invoke.mockResolvedValue(output);
  nothing.onImages.mockImplementationOnce(() => {
    nothing.lease.close();
    return Promise.resolve(undefined);
  });
  const none = await nothing.bridge.handle(
    requestOf(nothing.auth, callBody("t")),
  );
  expect(none.body).toMatchObject({ error: "TURN_INACTIVE" });
});

it("settles the calls admitted before a revocation", async () => {
  const { bridge, auth, invoke, lease } = activeOf();
  let release: () => void = () => undefined;
  invoke.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ isValid: true, output: OK_OUTPUT });
      }),
  );
  await lease.settle();
  const pending = bridge.handle(requestOf(auth, callBody("t")));
  await lease.settle(99);
  const settled = lease.settle(2);
  const all = lease.settle();
  release();
  await expect(pending).resolves.toMatchObject({ status: 200 });
  await settled;
  await all;
});

it("opens an MCP credential and lists, calls and refuses through it", async () => {
  const { bridge, lease, invoke, turn } = fixtureOf();
  const first = lease.openMcp();
  const mcp = lease.openMcp();
  const handle = (
    authorization: string,
    method: string,
    body: string | null,
  ): Promise<PicaBridgeResponse> =>
    bridge.handle(requestOf(authorization, body, { method }));
  await expect(
    handle(first.authorization, "POST", rpc("ping")),
  ).resolves.toMatchObject({ status: 401 });
  await expect(handle(mcp.authorization, "DELETE", null)).resolves.toEqual({
    status: 200,
    body: null,
  });
  await expect(handle(mcp.authorization, "GET", null)).resolves.toMatchObject({
    status: 405,
  });
  await expect(handle(mcp.authorization, "POST", null)).resolves.toMatchObject({
    status: 413,
  });
  const huge = "x".repeat(PICA_BRIDGE_MAXIMUM_BODY + 1);
  await expect(handle(mcp.authorization, "POST", huge)).resolves.toMatchObject({
    status: 413,
  });
  const list = await handle(mcp.authorization, "POST", rpc("tools/list"));
  expect(JSON.stringify(list.body)).toContain("wiki_page_create");
  const call = rpc("tools/call", { name: "t", arguments: {} });
  const idle = await handle(mcp.authorization, "POST", call);
  expect(JSON.stringify(idle.body)).toContain("TURN_INACTIVE");
  lease.setTurn(turn);
  const done = await handle(mcp.authorization, "POST", call);
  expect(JSON.stringify(done.body)).not.toContain("isError");
  invoke.mockResolvedValueOnce({
    isValid: true,
    output: { ok: false, result: null, error: "E" },
  });
  const failed = await handle(mcp.authorization, "POST", call);
  expect(JSON.stringify(failed.body)).toContain("isError");
  lease.close();
  await expect(handle(mcp.authorization, "POST", call)).resolves.toMatchObject({
    status: 401,
  });
});

it("binds a session channel to the jobs of its agent and conversation", async () => {
  const { bridge, lease, owner, turn, invoke, authorize, controller } =
    fixtureOf();
  const channel = lease.openMcpChannel();
  const call = rpc("tools/call", { name: "t", arguments: {} });
  const send = (): Promise<PicaBridgeResponse> =>
    bridge.handle(requestOf(channel.descriptor.authorization, call));
  expect(JSON.stringify((await send()).body)).toContain("TURN_INACTIVE");
  lease.setTurn(turn);
  expect(JSON.stringify((await send()).body)).not.toContain("TURN_INACTIVE");
  lease.close();
  expect(JSON.stringify((await send()).body)).toContain("TURN_INACTIVE");

  const next = bridge.open({ ...owner, jobId: "job-2" });
  next.attachMcpChannel(channel);
  const later = bridge.open({ ...owner, jobId: "job-3" });
  later.attachMcpChannel(channel);
  next.close();
  expect(JSON.stringify((await send()).body)).toContain("TURN_INACTIVE");
  later.setTurn(
    turnOf(invoke, authorize, controller, {
      context: asType({
        runId: "job-3",
        userId: "user-1",
        sessionId: "session-1",
        signal: controller.signal,
        authorize,
      }),
    }),
  );
  expect(JSON.stringify((await send()).body)).not.toContain("TURN_INACTIVE");
  later.close();
  channel.close();
  await expect(send()).resolves.toMatchObject({ status: 401 });
});

it("refuses to attach a foreign, unknown or closed channel", () => {
  const { bridge, lease, owner } = fixtureOf();
  const channel = lease.openMcpChannel();
  const foreignAgent = bridge.open({ ...owner, userId: "user-2" });
  const foreignSession = bridge.open({ ...owner, sessionId: "session-2" });
  expect(() => foreignAgent.attachMcpChannel(channel)).toThrow(ChatError);
  expect(() => foreignSession.attachMcpChannel(channel)).toThrow(ChatError);
  const unknown = asType<Parameters<typeof lease.attachMcpChannel>[0]>({
    owner: channel.owner,
    descriptor: channel.descriptor,
    close: vi.fn(),
  });
  expect(() => lease.attachMcpChannel(unknown)).toThrow(ChatError);
  channel.close();
  expect(() => lease.attachMcpChannel(channel)).toThrow(ChatError);
});

it("gives a freshly issued channel a binding that admits no call", () => {
  const { lease } = fixtureOf();
  const set = vi.spyOn(Map.prototype, "set");
  lease.openMcpChannel();
  const accesses = set.mock.calls
    .map(([, value]) => value as { readonly binding?: () => unknown })
    .filter((value) => typeof value?.binding === "function");
  set.mockRestore();
  expect(accesses[0]?.binding?.()).toBeNull();
});
