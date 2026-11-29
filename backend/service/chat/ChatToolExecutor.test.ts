import { beforeEach, expect, it, vi } from "vitest";

import { AgentAuthorizationError } from "@/backend/error/AgentAuthorizationError";
import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { ChatError } from "@/backend/error/ChatErrors";
import { McpTicketError } from "@/backend/service/mcp/ticket/McpTicketError";

import { ChatToolExecutor } from "./ChatToolExecutor";

import type { ChatToolDependencies } from "./ChatToolExecutor";
import type { PicaIdentity } from "./PicaIdentityService";
import type { PicaPlanTurn } from "./PicaPlanConfirmation";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RepositoryReadService } from "@/backend/service/github/RepositoryReadService";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
  logEvent: vi.fn(),
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const identity = doubleOf<PicaIdentity>({ userId: "u1" });

const router = { handle: vi.fn() };
const verify = vi.fn();

function executorOf(
  extra: Partial<ChatToolDependencies> = {},
): ChatToolExecutor {
  return new ChatToolExecutor({
    identities: { verify },
    router: doubleOf<ChatToolDependencies["router"]>(router),
    ...extra,
  });
}

function contextOf(runId = "run1"): RuntimeExecutionContext {
  return {
    authorize: vi.fn(async () => undefined),
    runId,
    sessionId: "s1",
    signal: new AbortController().signal,
    userId: "u1",
  };
}

function turnOf(id: string, message = "hello"): PicaPlanTurn {
  return { confirmation: "DELETE", id, message };
}

beforeEach(() => {
  router.handle.mockReset();
  router.handle.mockResolvedValue({ result: { value: 1 } });
  verify.mockReset();
  verify.mockResolvedValue(identity);
});

it("exposes the repository read service", () => {
  const repositoryReads = doubleOf<RepositoryReadService>({});

  expect(executorOf({ repositoryReads }).repositoryReads()).toBe(
    repositoryReads,
  );
  expect(executorOf().repositoryReads()).toBeUndefined();
});

it("refuses operations outside the catalog", async () => {
  expect(
    await executorOf().run(
      "u1",
      { operation: "files.read", parameters: {} },
      null,
    ),
  ).toEqual({ ok: false, error: "UNKNOWN_OPERATION" });
});

it("requires a confirmation word for confirmed administration", async () => {
  expect(
    await executorOf().run(
      "u1",
      { operation: "admin.users.setActive", parameters: {} },
      null,
    ),
  ).toEqual({ ok: false, error: "CONFIRMATION_REQUIRED" });
});

it("runs a read without operation ID and strips server keys", async () => {
  const outcome = await executorOf().run(
    "u1",
    {
      operation: "wiki.search",
      parameters: { confirmation: "x", operationId: "y", text: "a" },
    },
    "DELETE",
  );

  expect(outcome).toEqual({ ok: true, result: { value: 1 } });
  expect(router.handle).toHaveBeenCalledWith(identity, {
    operation: "wiki.search",
    parameters: { text: "a" },
  });
});

it("adds an operation ID and the confirmation to a confirmed write", async () => {
  router.handle.mockResolvedValue({
    result: null,
    temporaryPassword: "secret",
  });

  const outcome = await executorOf().run(
    "u1",
    { operation: "admin.users.setActive", parameters: {} },
    "DELETE",
  );

  expect(outcome).toEqual({
    ok: true,
    result: null,
    temporaryPassword: "secret",
  });
  expect(router.handle.mock.calls[0]?.[1]).toMatchObject({
    parameters: { confirmation: "DELETE" },
  });
  expect(router.handle.mock.calls[0]?.[1]).toHaveProperty(
    "parameters.operationId",
    expect.any(String),
  );
});

it("prefers the ticket lifecycle, then the calendar, then the router", async () => {
  const ticketLifecycle = { handle: vi.fn(async () => ({ result: "ticket" })) };
  const calendar = { handle: vi.fn(async () => ({ result: "calendar" })) };
  const action = { operation: "ticket.restore", parameters: {} };

  expect(
    await executorOf({ calendar, ticketLifecycle }).run("u1", action, null),
  ).toEqual({
    ok: true,
    result: "ticket",
  });

  ticketLifecycle.handle.mockResolvedValue(undefined as never);
  expect(
    await executorOf({ calendar, ticketLifecycle }).run("u1", action, null),
  ).toEqual({
    ok: true,
    result: "calendar",
  });

  calendar.handle.mockResolvedValue(undefined as never);
  expect(
    await executorOf({ calendar, ticketLifecycle }).run("u1", action, null),
  ).toEqual({
    ok: true,
    result: { value: 1 },
  });
});

it("maps a failed identity check to an access denial", async () => {
  verify.mockRejectedValue(new AgentAuthorizationError());
  const action = { operation: "wiki.search", parameters: {} };

  await expect(executorOf().run("u1", action, null)).rejects.toBeInstanceOf(
    ChatError,
  );

  verify.mockRejectedValue(new TypeError("boom"));
  await expect(executorOf().run("u1", action, null)).rejects.toBeInstanceOf(
    TypeError,
  );
});

it("turns thrown errors into stable codes", async () => {
  const action = { operation: "wiki.search", parameters: {} };
  const lifecycle = { operation: "ticket.restore", parameters: {} };

  router.handle.mockRejectedValueOnce(new AgentOperationError("CONFLICT"));
  expect(await executorOf().run("u1", action, null)).toEqual({
    ok: false,
    error: "CONFLICT",
  });

  router.handle.mockRejectedValueOnce(
    new AgentOperationError("CONFLICT", { reason: "x" }),
  );
  expect(await executorOf().run("u1", action, null)).toEqual({
    ok: false,
    error: "CONFLICT",
    details: { reason: "x" },
  });

  router.handle.mockRejectedValueOnce(new AgentAuthorizationError());
  expect(await executorOf().run("u1", action, null)).toEqual({
    ok: false,
    error: "FORBIDDEN",
  });

  router.handle.mockRejectedValueOnce(new McpTicketError("not_found"));
  expect(await executorOf().run("u1", lifecycle, null)).toEqual({
    ok: false,
    error: "NOT_FOUND",
  });

  router.handle.mockRejectedValueOnce(new Error("x"));
  expect(await executorOf().run("u1", lifecycle, null)).toEqual({
    ok: false,
    error: "FAILED",
  });

  router.handle.mockRejectedValueOnce(new Error("x"));
  expect(await executorOf().run("u1", action, null)).toEqual({
    ok: false,
    error: "FAILED",
  });
});

it("runs native plan operations with stable operation IDs", async () => {
  const executor = executorOf();

  expect(
    await executor.runPlan(
      { operation: "wiki.search", parameters: {} },
      contextOf(),
      turnOf("t1"),
    ),
  ).toEqual({ ok: false, error: "UNKNOWN_OPERATION" });
  expect(
    await executor.runPlan(
      { operation: "nope", parameters: {} },
      contextOf(),
      turnOf("t1"),
    ),
  ).toEqual({ ok: false, error: "UNKNOWN_OPERATION" });

  await executor.runPlan(
    { operation: "plans.list", parameters: { operationId: "x" } },
    contextOf(),
    turnOf("t1"),
  );
  expect(router.handle.mock.calls[0]?.[1]).toEqual({
    operation: "plans.list",
    parameters: {},
  });

  await executor.runPlan(
    { operation: "plans.play", parameters: { planId: "p" } },
    contextOf(),
    turnOf("t1"),
  );
  expect(router.handle.mock.calls[1]?.[1]).toMatchObject({
    parameters: { planId: "p" },
  });
  expect(router.handle.mock.calls[1]?.[1]).toHaveProperty(
    "parameters.operationId",
    expect.any(String),
  );
});

it("refuses administrator operations that are not offered", async () => {
  const executor = executorOf();

  for (const operation of ["nope", "plans.list", "admin.users.create"])
    expect(
      await executor.runAdmin(
        { operation, parameters: {} },
        contextOf(),
        turnOf("t1"),
      ),
    ).toEqual({ ok: false, error: "UNKNOWN_OPERATION" });
});

it("runs a plain administrator read and an unconfirmed deletion directly", async () => {
  const executor = executorOf();

  expect(
    await executor.runAdmin(
      { operation: "admin.users.list", parameters: { operationId: "x" } },
      contextOf(),
      turnOf("t1"),
    ),
  ).toEqual({ ok: true, result: { value: 1 } });
  expect(
    await executor.runAdmin(
      { operation: "admin.groups.delete", parameters: {} },
      contextOf(),
      turnOf("t1"),
    ),
  ).toEqual({ ok: true, result: { value: 1 } });
  expect(router.handle.mock.calls[0]?.[1]).toEqual({
    operation: "admin.users.list",
    parameters: {},
  });
});

it("holds back a critical change until a later explicit approval", async () => {
  const executor = executorOf();
  const action = {
    operation: "admin.users.setActive",
    parameters: { userId: "x" },
  };

  const prompt = await executor.runAdmin(action, contextOf(), turnOf("t1"));
  expect(prompt).toMatchObject({ ok: false, error: "CONFIRMATION_REQUIRED" });
  expect(router.handle).not.toHaveBeenCalled();

  const outcome = await executor.runAdmin(
    action,
    contextOf("run2"),
    turnOf("t2", "ja"),
  );
  expect(outcome).toEqual({ ok: true, result: { value: 1 } });
  expect(router.handle.mock.calls[0]?.[1]).toMatchObject({
    parameters: { confirmation: "DELETE" },
  });
  expect(router.handle.mock.calls[0]?.[1]).toHaveProperty(
    "parameters.operationId",
    expect.any(String),
  );
});

it("asks for approval when a service holds a change back", async () => {
  router.handle.mockImplementation(async (actorIdentity, request) => {
    void actorIdentity;
    if (request.parameters.confirmation) return { result: "done" };
    throw new AgentOperationError("CONFIRMATION_REQUIRED");
  });
  const executor = executorOf();
  const action = {
    operation: "ticket.setTitle",
    parameters: { ticketId: "t" },
  };

  expect(
    await executor.runAdmin(action, contextOf(), turnOf("t1")),
  ).toMatchObject({
    error: "CONFIRMATION_REQUIRED",
    result: { operation: "ticket.setTitle" },
  });
  expect(
    await executor.runAdmin(action, contextOf("run2"), turnOf("t2", "yes")),
  ).toEqual({
    ok: true,
    result: "done",
  });
});
