import { beforeEach, expect, it, vi } from "vitest";

import { z } from "zod";

import { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";

import {
  isChatDeleteOperation,
  isChatWriteOperation,
  listChatOperations,
} from "../ChatToolCatalog";

import {
  applyAgentToolPolicy,
  auditAgentToolCalls,
  closeAgentToolkitJob,
  createAgentToolkitJob,
  guardBrowserCall,
  guardPagesOperation,
  isConsequentialOperation,
  registerAgentToolkitTools,
  requireApproval,
} from "./AgentToolkit";

import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolCall } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { AgentChatHistory } from "@/definition/AgentChatHistory";
import type { AgentChatInteractions } from "@/definition/AgentChatQuestion";
import type { AgentChatTasks } from "@/definition/AgentChatTask";
import type { AgentToolGroupMode } from "@/definition/AgentToolGroups";
import type { AgentToolPolicy } from "@/definition/AgentToolGroups";
import type { PicaArchiveConfirmation } from "../PicaArchiveConfirmation";
import type { PicaPlanConfirmation } from "../PicaPlanConfirmation";
import type { AgentToolkitBinding, AgentToolkitTurn } from "./AgentToolkit";
import type {
  AgentToolkitJob,
  AgentToolkitTool,
} from "./AgentToolkitContracts";

const mocks = vi.hoisted(() => ({
  close: vi.fn(async () => undefined),
  launcher: { launch: vi.fn() },
  logEvent: vi.fn(),
  registerHistory: vi.fn(),
  registerInteractions: vi.fn(),
  registerTasks: vi.fn(),
  readPage: vi.fn(),
  execute: vi.fn(),
  isConsequential: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logEvent: mocks.logEvent }));
vi.mock("./AgentShellJobs", () => ({
  AgentShellJobs: class {
    public readonly close = mocks.close;
  },
}));
vi.mock("./AgentShellLauncher", () => ({
  createAgentShellLauncher: () => mocks.launcher,
}));
vi.mock(import("./AgentWebTools"), async (importOriginal) => ({
  ...(await importOriginal()),
  readPublicWebPage: mocks.readPage,
}));
vi.mock("./AgentChatHistoryTools", () => ({
  AGENT_HISTORY_READ_TOOL: "verlauf_lesen",
  AGENT_HISTORY_SEARCH_TOOL: "verlauf_durchsuchen",
  registerAgentChatHistoryTools: mocks.registerHistory,
}));
vi.mock("./AgentChatInteractionTools", () => ({
  AGENT_ASK_TOOL: "rueckfrage",
  AGENT_SAY_TOOL: "nachricht_senden",
  registerAgentChatInteractionTools: mocks.registerInteractions,
}));
vi.mock("./AgentChatTaskTools", () => ({
  AGENT_TASK_WRITE_TOOLS: [],
  registerAgentChatTaskTools: mocks.registerTasks,
}));
vi.mock(import("./AgentToolkitCatalog"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    AGENT_TOOLKIT_TOOLS: [
      {
        id: "web_abrufen",
        group: "web",
        isWrite: false,
        description: "Fetch",
        inputSchema: (await import("zod")).z.object({}).strict(),
        execute: mocks.execute,
      },
      {
        id: "datei_loeschen",
        group: "files",
        isWrite: true,
        description: "Delete",
        inputSchema: (await import("zod")).z.object({}).strict(),
        isConsequential: mocks.isConsequential,
        execute: mocks.execute,
      },
    ] satisfies readonly AgentToolkitTool[],
  };
});

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function policyOf(
  mode: AgentToolGroupMode,
  overrides: Partial<AgentToolPolicy> = {},
): AgentToolPolicy {
  return {
    shell: mode,
    files: mode,
    web: mode,
    browser: mode,
    pages: mode,
    chat: mode,
    ...overrides,
  };
}

function contextOf(
  controller = new AbortController(),
): RuntimeExecutionContext {
  return {
    userId: "u1",
    sessionId: "s1",
    runId: "r1",
    signal: controller.signal,
    authorize: async () => undefined,
  };
}

const turn: AgentToolkitTurn = { id: "t1", message: "ok" };
const okOutcome = { ok: true, result: "done", error: null };

function approvalsOf(isApproved: boolean): PicaPlanConfirmation {
  return doubleOf<PicaPlanConfirmation>({
    consume: vi.fn(() => isApproved),
  });
}

function bindingOf(
  policy: AgentToolPolicy,
  extra: Partial<AgentToolkitJob> = {},
  approvals?: PicaPlanConfirmation,
): AgentToolkitBinding {
  const job = doubleOf<AgentToolkitJob>({
    agentId: "a1",
    root: "/r",
    policy,
    ...extra,
  });
  return approvals ? { job, approvals } : { job };
}

const operations = listChatOperations();
const readOperation = operations.find(
  (operation) =>
    !isChatWriteOperation(operation) && !isChatDeleteOperation(operation),
);
const writeOperation = operations.find(
  (operation) =>
    isChatWriteOperation(operation) && !isChatDeleteOperation(operation),
);
const deleteOperation = operations.find(isChatDeleteOperation);

beforeEach(() => {
  mocks.execute.mockResolvedValue(okOutcome);
  mocks.isConsequential.mockReturnValue(false);
});

it("creates a job with defaults and with every option", async () => {
  const minimal = createAgentToolkitJob({
    agentId: "a1",
    root: "/r",
    policy: policyOf("full"),
  });

  expect(minimal.launcher).toBe(mocks.launcher);
  expect(minimal.readPage).toBe(mocks.readPage);
  expect(minimal).not.toHaveProperty("protectedDirectories");
  expect(minimal).not.toHaveProperty("interactions");
  expect(minimal).not.toHaveProperty("chatTasks");
  expect(minimal).not.toHaveProperty("history");

  const launcher = doubleOf<AgentToolkitJob["launcher"]>({});
  const readPage = vi.fn();
  const interactions = doubleOf<AgentChatInteractions>({});
  const chatTasks = doubleOf<AgentChatTasks>({});
  const history = doubleOf<AgentChatHistory>({});
  const full = createAgentToolkitJob({
    agentId: "a1",
    root: "/r",
    policy: policyOf("full"),
    protectedDirectories: ["/p"],
    launcher,
    readPage,
    interactions,
    chatTasks,
    history,
  });

  expect(full).toMatchObject({
    launcher,
    readPage,
    interactions,
    chatTasks,
    history,
    protectedDirectories: ["/p"],
  });
  await closeAgentToolkitJob(full);
  expect(mocks.close).toHaveBeenCalledTimes(1);
});

it("treats deleting, archiving and confirmed calendar deletion as consequential", () => {
  expect(isConsequentialOperation("calendar.event.delete", {})).toBe(false);
  expect(
    isConsequentialOperation("calendar.event.delete", { confirmed: true }),
  ).toBe(true);
  expect(isConsequentialOperation("ticket.archive", { confirmed: true })).toBe(
    true,
  );
  expect(isConsequentialOperation("ticket.archiveSelection", {})).toBe(false);
  expect(isConsequentialOperation(deleteOperation ?? "", {})).toBe(true);
  expect(isConsequentialOperation(readOperation ?? "", {})).toBe(false);
  expect(isConsequentialOperation("unknown.operation", {})).toBe(false);
});

it("lets an approved step run and holds back an unapproved one", () => {
  const call = { tool: "x", parameters: { a: 1 }, context: contextOf(), turn };

  expect(
    requireApproval(bindingOf(policyOf("full"), {}, approvalsOf(true)), call),
  ).toBeNull();
  const prompt = requireApproval(
    bindingOf(policyOf("full"), {}, approvalsOf(false)),
    call,
  );
  expect(prompt).toMatchObject({ ok: false, error: "CONFIRMATION_REQUIRED" });
});

it("uses the shared approvals of the process by default", () => {
  const prompt = requireApproval(bindingOf(policyOf("full")), {
    tool: "x",
    parameters: {},
    context: contextOf(),
    turn: { message: "hello" },
  });

  expect(prompt?.error).toBe("CONFIRMATION_REQUIRED");
});

it("guards Pages operations by group mode and rights", () => {
  const context = contextOf();
  const base = { parameters: {}, context, turn };
  const full = bindingOf(policyOf("full"), {}, approvalsOf(false));

  expect(
    guardPagesOperation(bindingOf(policyOf("off")), {
      ...base,
      operation: "x",
    }),
  ).toMatchObject({ error: "TOOL_GROUP_DISABLED" });
  expect(
    guardPagesOperation(bindingOf(policyOf("read")), {
      ...base,
      operation: "unknown.operation",
    }),
  ).toMatchObject({ error: "READ_ONLY_ACCESS" });
  expect(
    guardPagesOperation(bindingOf(policyOf("read")), {
      ...base,
      operation: writeOperation ?? "",
    }),
  ).toMatchObject({ error: "READ_ONLY_ACCESS" });
  expect(
    guardPagesOperation(bindingOf(policyOf("read")), {
      ...base,
      operation: readOperation ?? "",
    }),
  ).toBeNull();
  expect(
    guardPagesOperation(bindingOf(policyOf("read"), {}, approvalsOf(true)), {
      ...base,
      operation: writeOperation ?? "",
      canWritePages: true,
    }),
  ).toBeNull();
  expect(
    guardPagesOperation(full, { ...base, operation: deleteOperation ?? "" }),
  ).toMatchObject({ error: "CONFIRMATION_REQUIRED" });
});

it("hands archive steps to the archive confirmations", () => {
  const outcome = { ok: false, result: null, error: "CONFIRMATION_CLOSED" };
  const guardExecution = vi.fn(() => outcome);
  const archiveConfirmations = doubleOf<PicaArchiveConfirmation>({
    guardExecution,
  });
  const call = {
    operation: "ticket.archive",
    parameters: { confirmed: true },
    context: contextOf(),
    turn,
  };

  expect(
    guardPagesOperation(bindingOf(policyOf("full"), {}, approvalsOf(false)), {
      ...call,
      archiveConfirmations,
    }),
  ).toBe(outcome);
  expect(
    guardPagesOperation(bindingOf(policyOf("full"), {}, approvalsOf(false)), {
      ...call,
      operation: "calendar.event.delete",
      archiveConfirmations,
    }),
  ).toMatchObject({ error: "CONFIRMATION_REQUIRED" });
  expect(guardExecution).toHaveBeenCalledTimes(1);
});

it("guards browser calls by policy and submission", async () => {
  const context = contextOf();
  const approvals = approvalsOf(false);
  const call = (
    tool: string,
    parameters: Record<string, unknown>,
  ): Parameters<typeof guardBrowserCall>[1] => ({
    tool,
    parameters,
    context,
    turn,
  });

  await expect(
    guardBrowserCall(
      bindingOf(policyOf("full", { browser: "off" })),
      call("browser_open", {}),
    ),
  ).resolves.toMatchObject({ error: "TOOL_GROUP_DISABLED" });
  await expect(
    guardBrowserCall(
      bindingOf(policyOf("full", { browser: "read" })),
      call("browser_click", {}),
    ),
  ).resolves.toMatchObject({ error: "READ_ONLY_ACCESS" });
  const full = bindingOf(policyOf("full"), {}, approvals);
  await expect(
    guardBrowserCall(full, call("browser_click", {})),
  ).resolves.toBeNull();
  await expect(
    guardBrowserCall(full, call("browser_form", {})),
  ).resolves.toBeNull();
  await expect(
    guardBrowserCall(full, call("browser_form", { submit: "go" })),
  ).resolves.toMatchObject({ error: "CONFIRMATION_REQUIRED" });
  await expect(
    guardBrowserCall(full, call("browser_type", { submit: true })),
  ).resolves.toMatchObject({ error: "CONFIRMATION_REQUIRED" });
  await expect(
    guardBrowserCall(full, call("browser_type", { submit: false })),
  ).resolves.toBeNull();
});

function registerWith(
  binding: AgentToolkitBinding,
  admit: () => Promise<void> = async () => undefined,
  archiveConfirmations?: PicaArchiveConfirmation,
): RuntimeToolRegistry {
  const registry = new RuntimeToolRegistry();
  registerAgentToolkitTools(registry, {
    binding,
    turn,
    admit,
    archiveConfirmations,
  });
  return registry;
}

it("registers the toolkit tools the policy offers", () => {
  const registry = registerWith(bindingOf(policyOf("read")));

  expect(registry.describe().map((tool) => tool.id)).toEqual(["web_abrufen"]);
  expect(mocks.registerInteractions).not.toHaveBeenCalled();
  expect(mocks.registerHistory).not.toHaveBeenCalled();
  expect(mocks.registerTasks).not.toHaveBeenCalled();
});

it("registers the chat tools bound to the job", () => {
  const approvals = approvalsOf(true);
  const interactions = doubleOf<AgentChatInteractions>({});
  const history = doubleOf<AgentChatHistory>({});
  const chatTasks = doubleOf<AgentChatTasks>({});
  const archiveConfirmations = doubleOf<PicaArchiveConfirmation>({});
  registerWith(
    bindingOf(
      policyOf("full"),
      { interactions, history, chatTasks },
      approvals,
    ),
    async () => undefined,
    archiveConfirmations,
  );

  expect(mocks.registerInteractions).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      interactions,
      approvals,
      archiveConfirmations,
      turnId: "t1",
    }),
  );
  expect(mocks.registerHistory).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ history }),
  );
  const tasks: unknown = mocks.registerTasks.mock.calls[0]?.[1];
  expect(tasks).toMatchObject({ tasks: chatTasks, mode: "full" });
  const requireTaskApproval = (
    tasks as {
      requireApproval: (call: {
        tool: string;
        parameters: Record<string, unknown>;
        context: RuntimeExecutionContext;
      }) => unknown;
    }
  ).requireApproval;
  expect(
    requireTaskApproval({ tool: "x", parameters: {}, context: contextOf() }),
  ).toBeNull();
});

it("uses the shared approvals for the chat tools without a store", () => {
  registerWith(
    bindingOf(policyOf("full"), {
      interactions: doubleOf<AgentChatInteractions>({}),
    }),
  );

  expect(mocks.registerInteractions.mock.calls[0][1].approvals).toBeDefined();
});

it("skips the chat tools of a chat group that is off", () => {
  registerWith(
    bindingOf(policyOf("full", { chat: "off" }), {
      interactions: doubleOf<AgentChatInteractions>({}),
      history: doubleOf<AgentChatHistory>({}),
    }),
  );

  expect(mocks.registerInteractions).not.toHaveBeenCalled();
  expect(mocks.registerHistory).not.toHaveBeenCalled();
});

it("runs a toolkit tool after authorization and policy checks", async () => {
  const registry = registerWith(bindingOf(policyOf("full")));

  await expect(
    registry.invoke("web_abrufen", {}, contextOf()),
  ).resolves.toEqual({ isValid: true, output: okOutcome });
  expect(mocks.execute).toHaveBeenCalledTimes(1);
});

it("refuses a call after failed authorization", async () => {
  const registry = registerWith(bindingOf(policyOf("full")), async () => {
    throw new Error("denied");
  });

  await expect(registry.invoke("web_abrufen", {}, contextOf())).rejects.toThrow(
    "denied",
  );
  expect(mocks.execute).not.toHaveBeenCalled();
});

it("refuses a tool whose group the policy switched off after registration", async () => {
  const binding = bindingOf(policyOf("full"));
  const registry = registerWith(binding);
  const mutable = binding.job.policy as { web: AgentToolGroupMode };

  mutable.web = "off";
  await expect(
    registry.invoke("web_abrufen", {}, contextOf()),
  ).resolves.toMatchObject({ output: { error: "TOOL_GROUP_DISABLED" } });
  mutable.web = "full";
  (binding.job.policy as { files: AgentToolGroupMode }).files = "read";
  await expect(
    registry.invoke("datei_loeschen", {}, contextOf()),
  ).resolves.toMatchObject({ output: { error: "READ_ONLY_ACCESS" } });
});

it("holds back a consequential tool call until approved", async () => {
  mocks.isConsequential.mockReturnValue(true);
  const denied = registerWith(
    bindingOf(policyOf("full"), {}, approvalsOf(false)),
  );

  await expect(
    denied.invoke("datei_loeschen", {}, contextOf()),
  ).resolves.toMatchObject({ output: { error: "CONFIRMATION_REQUIRED" } });
  expect(mocks.execute).not.toHaveBeenCalled();

  const approved = registerWith(
    bindingOf(policyOf("full"), {}, approvalsOf(true)),
  );
  await approved.invoke("datei_loeschen", {}, contextOf());
  expect(mocks.execute).toHaveBeenCalledTimes(1);
});

it("does not run a tool of an aborted turn", async () => {
  const controller = new AbortController();
  const registry = registerWith(bindingOf(policyOf("full")));
  controller.abort();

  await expect(
    registry.invoke("web_abrufen", {}, contextOf(controller)),
  ).rejects.toBeDefined();
  expect(mocks.execute).not.toHaveBeenCalled();
});

function registryWith(ids: readonly string[]): RuntimeToolRegistry {
  const registry = new RuntimeToolRegistry();
  for (const id of ids)
    registry.register({
      id,
      description: id,
      inputSchema: z.object({}).strict(),
      outputSchema: z.unknown(),
      execute: async () => okOutcome,
    });
  return registry;
}

function idsOf(registry: RuntimeToolRegistry): string[] {
  return registry.describe().map((tool) => tool.id);
}

it("removes the tools the policy does not offer from the registry", () => {
  const registry = registryWith([
    "web_abrufen",
    "datei_loeschen",
    "calendar_event_create",
  ]);

  applyAgentToolPolicy(registry, policyOf("read"));

  expect(idsOf(registry)).toEqual(["web_abrufen"]);
});

it("lets an account with Pages rights write in a Pages group in read mode", () => {
  const withRights = registryWith(["calendar_event_create"]);
  const withoutRights = registryWith(["calendar_event_create"]);
  const full = registryWith(["calendar_event_create"]);

  applyAgentToolPolicy(withRights, policyOf("read"), true);
  applyAgentToolPolicy(withoutRights, policyOf("read"));
  applyAgentToolPolicy(full, policyOf("full"), true);

  expect(idsOf(withRights)).toEqual(["calendar_event_create"]);
  expect(idsOf(withoutRights)).toEqual([]);
  expect(idsOf(full)).toEqual(["calendar_event_create"]);
});

it("records every call without arguments or output", async () => {
  const registry = new RuntimeToolRegistry();
  const outputs: Record<string, unknown> = {
    good: okOutcome,
    refused: { ok: false, result: null, error: "NOPE" },
    failed: { ok: false, result: null, error: null },
    odd: "text",
  };
  for (const id of Object.keys(outputs))
    registry.register({
      id,
      description: id,
      inputSchema: z.object({}).strict(),
      outputSchema: z.unknown(),
      execute: async () => outputs[id],
    });
  auditAgentToolCalls(registry, "a1");

  for (const id of Object.keys(outputs))
    await registry.invoke(id, {}, contextOf());
  await registry.invoke("good", { extra: 1 }, contextOf());

  const results = mocks.logEvent.mock.calls.map(
    ([event]) => event.metadata.result,
  );
  expect(results).toEqual(["ok", "NOPE", "FAILED", "ok", "INVALID_ARGUMENTS"]);
  expect(mocks.logEvent.mock.calls[0][0]).toMatchObject({
    event: "agent.tool.call",
    metadata: { agentId: "a1", sessionId: "s1", tool: "good" },
  });
});

it("records a call that names no session and no duration", () => {
  let observer: (call: RuntimeToolCall) => void = () => undefined;
  const registry = doubleOf<RuntimeToolRegistry>({
    observe: (next: (call: RuntimeToolCall) => void) => {
      observer = next;
    },
  });
  auditAgentToolCalls(registry, "a1");

  observer({
    id: "t",
    input: {},
    invocation: { isValid: true, output: okOutcome },
  });

  expect(mocks.logEvent.mock.calls[0][0].metadata).toMatchObject({
    sessionId: null,
    durationMs: null,
  });
});
