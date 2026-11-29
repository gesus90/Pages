import { beforeEach, expect, it, vi } from "vitest";

import { ChatAnswerFileError } from "./ChatAnswerFileService";
import { CHAT_MAXIMUM_ACTIONS } from "./ChatExecutionLimits";
import {
  PICA_NATIVE_OPERATIONS,
  createPicaTools,
  createPicaToolState,
} from "./PicaTools";

import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { PicaToolsInput } from "./PicaTools";
import type { PicaToolOutcome } from "./PicaToolSchemas";

const mocks = vi.hoisted(() => ({
  registerPicaRepositoryTools: vi.fn(),
  registerPicaChatTools: vi.fn(),
  registerPicaEmployeeTools: vi.fn(),
  registerPicaAgentDeletionTools: vi.fn(),
  registerPicaHostFileTools: vi.fn(),
  registerPicaPlanTools: vi.fn(),
  registerPicaRecipeTool: vi.fn(),
  observePicaToolUse: vi.fn(),
  registerPicaAutomationTools: vi.fn(),
  registerPicaCalendarTools: vi.fn(),
  registerPicaAdminTools: vi.fn(),
  registerPicaOperatorTools: vi.fn(),
  registerPicaStorageTools: vi.fn(),
  registerAgentBrowserTools: vi.fn(),
  registerPicaBrowserTools: vi.fn(),
  applyAgentToolPolicy: vi.fn(),
  auditAgentToolCalls: vi.fn(),
  guardPagesOperation: vi.fn(),
  guardBrowserCall: vi.fn(),
  registerAgentToolkitTools: vi.fn(),
}));

vi.mock("./PicaRepositoryTools", () => ({
  registerPicaRepositoryTools: mocks.registerPicaRepositoryTools,
}));
vi.mock("./PicaChatTools", () => ({
  registerPicaChatTools: mocks.registerPicaChatTools,
}));
vi.mock("./PicaEmployeeTools", () => ({
  registerPicaEmployeeTools: mocks.registerPicaEmployeeTools,
}));
vi.mock("./PicaAgentDeletionTools", () => ({
  registerPicaAgentDeletionTools: mocks.registerPicaAgentDeletionTools,
}));
vi.mock("./PicaHostFileTools", () => ({
  registerPicaHostFileTools: mocks.registerPicaHostFileTools,
}));
vi.mock("./PicaPlanTools", () => ({
  registerPicaPlanTools: mocks.registerPicaPlanTools,
}));
vi.mock("./PicaRecipeTool", () => ({
  registerPicaRecipeTool: mocks.registerPicaRecipeTool,
  observePicaToolUse: mocks.observePicaToolUse,
}));
vi.mock("./PicaAutomationTools", () => ({
  registerPicaAutomationTools: mocks.registerPicaAutomationTools,
}));
vi.mock("./PicaCalendarTools", () => ({
  registerPicaCalendarTools: mocks.registerPicaCalendarTools,
}));
vi.mock("./admin/PicaAdminTools", () => ({
  registerPicaAdminTools: mocks.registerPicaAdminTools,
}));
vi.mock("./admin/PicaOperatorTools", () => ({
  registerPicaOperatorTools: mocks.registerPicaOperatorTools,
}));
vi.mock("./admin/PicaStorageTools", () => ({
  registerPicaStorageTools: mocks.registerPicaStorageTools,
}));
vi.mock("./browser/PicaBrowserTools", () => ({
  registerAgentBrowserTools: mocks.registerAgentBrowserTools,
  registerPicaBrowserTools: mocks.registerPicaBrowserTools,
}));
vi.mock("./toolkit/AgentToolkit", () => ({
  applyAgentToolPolicy: mocks.applyAgentToolPolicy,
  auditAgentToolCalls: mocks.auditAgentToolCalls,
  guardPagesOperation: mocks.guardPagesOperation,
  guardBrowserCall: mocks.guardBrowserCall,
  registerAgentToolkitTools: mocks.registerAgentToolkitTools,
}));

type Dispatch = (
  operation: string,
  parameters: Readonly<Record<string, unknown>>,
  context: RuntimeExecutionContext,
) => Promise<PicaToolOutcome>;

const OK = { ok: true, result: { a: 1 } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.guardPagesOperation.mockReturnValue(null);
});

function context(): RuntimeExecutionContext {
  return {
    userId: "u1",
    sessionId: "s1",
    runId: "r1",
    signal: new AbortController().signal,
    authorize: vi.fn(async () => undefined),
  };
}

function run(): ReturnType<typeof vi.fn> {
  return vi.fn(async () => OK);
}

function inputWith(
  overrides: Record<string, unknown> = {},
  tools: Record<string, unknown> = {},
): PicaToolsInput {
  return {
    tools: { run: run(), ...tools },
    sessions: { confirmationWord: vi.fn(async () => "word") },
    authorize: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as PicaToolsInput;
}

function toolkit(
  policy: Record<string, string>,
  interactions = true,
): NonNullable<PicaToolsInput["toolkit"]> {
  return {
    job: { agentId: "agent-1", policy, interactions },
  } as unknown as NonNullable<PicaToolsInput["toolkit"]>;
}

async function invoke(
  registry: RuntimeToolRegistry,
  id: string,
  input: unknown,
): Promise<PicaToolOutcome> {
  const invocation = await registry.invoke(id, input, context());
  if (!invocation?.isValid) throw new Error("invalid call");
  return invocation.output as PicaToolOutcome;
}

function operationDispatch(): Dispatch {
  return (
    mocks.registerPicaPlanTools.mock.calls[0] as [
      unknown,
      { execute: Dispatch },
    ]
  )[1].execute;
}

it("offers the native read and write tools and shares the operation set", () => {
  const registry = createPicaTools(inputWith());
  const ids = registry.describe().map(({ id }) => id);

  expect(ids).toContain("projects_list");
  expect(ids).toContain("tickets_delete");
  expect(ids).not.toContain("chat_file_create");
  expect(mocks.registerPicaRepositoryTools).not.toHaveBeenCalled();
  expect(mocks.registerPicaPlanTools).toHaveBeenCalledOnce();
  expect(mocks.registerPicaAutomationTools).toHaveBeenCalledOnce();
  expect(mocks.registerPicaCalendarTools).toHaveBeenCalledOnce();
  expect(mocks.registerPicaRecipeTool).not.toHaveBeenCalled();
  expect(mocks.registerPicaOperatorTools).not.toHaveBeenCalled();
  expect(PICA_NATIVE_OPERATIONS.has("projects.list")).toBe(true);
  expect(createPicaToolState().budget.calls).toBe(0);
});

it("runs a read through the executor and fills the person of the call", async () => {
  const input = inputWith();
  const registry = createPicaTools(input);

  const outcome = await invoke(registry, "projects_list", {});
  await invoke(registry, "tickets_search", {
    projectId: "p1",
    assignedToMe: true,
  });

  expect(outcome).toEqual({ ok: true, result: '{"a":1}', error: null });
  expect(input.tools.run).toHaveBeenNthCalledWith(
    1,
    "u1",
    { operation: "projects.list", parameters: {} },
    null,
  );
  expect(input.tools.run).toHaveBeenNthCalledWith(
    2,
    "u1",
    {
      operation: "tickets.search",
      parameters: { projectId: "p1", limit: 20, assigneeId: "u1" },
    },
    null,
  );
});

it("renders a result without data as null", async () => {
  const input = inputWith();
  vi.mocked(input.tools.run).mockResolvedValue({ ok: true });

  const outcome = await invoke(createPicaTools(input), "projects_list", {});

  expect(outcome).toEqual({ ok: true, result: "null", error: null });
});

it("reports failed operations with their result and details", async () => {
  const input = inputWith();
  vi.mocked(input.tools.run)
    .mockResolvedValueOnce({ ok: false, error: "NOPE", result: { a: 1 } })
    .mockResolvedValueOnce({ ok: false, details: { b: 2 } })
    .mockResolvedValueOnce({ ok: false });
  const registry = createPicaTools(input);

  await expect(invoke(registry, "projects_list", {})).resolves.toEqual({
    ok: false,
    result: '{"result":{"a":1},"details":null}',
    error: "NOPE",
  });
  await expect(invoke(registry, "projects_list", {})).resolves.toEqual({
    ok: false,
    result: '{"result":null,"details":{"b":2}}',
    error: "FAILED",
  });
  await expect(invoke(registry, "projects_list", {})).resolves.toEqual({
    ok: false,
    result: null,
    error: "FAILED",
  });
});

it("refuses a call over the step limit and marks it", async () => {
  const onLimit = vi.fn();
  const withHandler = inputWith({ onLimit });
  const withoutHandler = inputWith();
  const state = createPicaToolState();
  state.budget.calls = CHAT_MAXIMUM_ACTIONS;

  const first = await invoke(
    createPicaTools(withHandler, state),
    "projects_list",
    {},
  );
  const second = await invoke(
    createPicaTools(withoutHandler, state),
    "projects_list",
    {},
  );

  expect(first.error).toBe("STEP_LIMIT");
  expect(second.error).toBe("STEP_LIMIT");
  expect(onLimit).toHaveBeenCalledOnce();
  expect(withHandler.tools.run).not.toHaveBeenCalled();
});

it("does not repeat a failed write unchanged but retries a held one", async () => {
  const input = inputWith();
  vi.mocked(input.tools.run).mockResolvedValue({ ok: false, error: "BAD" });
  const state = createPicaToolState();
  const registry = createPicaTools(input, state);

  await invoke(registry, "tickets_delete", { ticketId: "t1" });
  const again = await invoke(registry, "tickets_delete", { ticketId: "t1" });
  state.budget.calls = CHAT_MAXIMUM_ACTIONS;
  const limited = await invoke(registry, "tickets_delete", { ticketId: "t2" });
  state.budget.calls = 0;
  vi.mocked(input.tools.run).mockResolvedValue(OK);
  const retried = await invoke(registry, "tickets_delete", { ticketId: "t2" });

  expect(again.error).toBe("RETRY_REFUSED");
  expect(limited.error).toBe("STEP_LIMIT");
  expect(retried.ok).toBe(true);
  expect(input.tools.run).toHaveBeenCalledTimes(2);
});

it("lets a write held for approval run once approved", async () => {
  const input = inputWith({
    toolkit: toolkit({ pages: "write", chat: "off" }),
  });
  const registry = createPicaTools(input);
  mocks.guardPagesOperation
    .mockReturnValueOnce({
      ok: false,
      result: null,
      error: "CONFIRMATION_REQUIRED",
    })
    .mockReturnValueOnce({
      ok: false,
      result: null,
      error: "CONFIRMATION_ALREADY_ASKED",
    })
    .mockReturnValueOnce(null);

  const first = await invoke(registry, "tickets_delete", { ticketId: "t1" });
  const second = await invoke(registry, "tickets_delete", { ticketId: "t1" });
  const third = await invoke(registry, "tickets_delete", { ticketId: "t1" });

  expect(first.error).toBe("CONFIRMATION_REQUIRED");
  expect(second.error).toBe("CONFIRMATION_ALREADY_ASKED");
  expect(third.ok).toBe(true);
});

it("sends plan operations through the plan runner when one exists", async () => {
  const runPlan = vi.fn(async () => OK);
  const input = inputWith(
    { message: "play it", planTurnId: "turn-1" },
    { runPlan },
  );
  createPicaTools(input);
  const ctx = context();

  const planned = await operationDispatch()("plans.play", { id: 1 }, ctx);
  const other = await operationDispatch()("calendar.event.create", {}, ctx);

  expect(planned.ok).toBe(true);
  expect(runPlan).toHaveBeenCalledWith(
    { operation: "plans.play", parameters: { id: 1 } },
    ctx,
    { message: "play it", id: "turn-1", confirmation: "word" },
  );
  expect(other.ok).toBe(true);
  expect(input.tools.run).toHaveBeenCalledOnce();
});

it("runs plan operations as ordinary actions without a plan runner", async () => {
  const input = inputWith();
  createPicaTools(input);

  await operationDispatch()("plans.play", {}, context());

  expect(input.tools.run).toHaveBeenCalledWith(
    "u1",
    { operation: "plans.play", parameters: {} },
    null,
  );
});

it("holds an archive preview for the confirmation card", async () => {
  const holdPreview = vi
    .fn()
    .mockReturnValueOnce({ ok: false, result: { why: 1 } })
    .mockReturnValueOnce(null);
  const state = {
    ...createPicaToolState(),
    archiveConfirmations: { holdPreview },
  } as unknown as ReturnType<typeof createPicaToolState>;
  const registry = createPicaTools(
    inputWith({ toolkit: toolkit({ pages: "write", chat: "on" }) }),
    state,
  );

  const held = await invoke(registry, "tickets_archive", { ticketId: "t1" });
  const done = await invoke(registry, "tickets_archive", { ticketId: "t2" });

  expect(held).toEqual({ ok: false, result: '{"why":1}', error: "FAILED" });
  expect(done.ok).toBe(true);
  expect(mocks.guardPagesOperation.mock.calls[0]?.[1]).toMatchObject({
    archiveConfirmations: state.archiveConfirmations,
  });
});

it("keeps archive confirmations away without interactions or chat", async () => {
  for (const options of [
    toolkit({ pages: "write", chat: "on" }, false),
    toolkit({ pages: "write", chat: "off" }),
  ]) {
    mocks.guardPagesOperation.mockClear();
    const registry = createPicaTools(inputWith({ toolkit: options }));
    await invoke(registry, "projects_list", {});
    expect(mocks.guardPagesOperation.mock.calls[0]?.[1]).toMatchObject({
      archiveConfirmations: undefined,
    });
  }
});

it("stores an answer file for the run of the answer", async () => {
  const stage = vi.fn(async () => ({
    fileName: "a.md",
    contentType: "text/markdown",
    size: 3,
  }));
  const registry = createPicaTools(
    inputWith({ answerFiles: { stage }, answerRunId: "answer-run" }),
  );

  const outcome = await invoke(registry, "chat_file_create", {
    fileName: "a.md",
    content: "abc",
  });

  expect(JSON.parse(outcome.result ?? "")).toMatchObject({
    fileName: "a.md",
    size: 3,
  });
  expect(stage).toHaveBeenCalledWith(
    { userId: "u1", sessionId: "s1", runId: "answer-run" },
    expect.objectContaining({ fileName: "a.md" }),
  );
});

it("falls back to the run of the call and reports file errors", async () => {
  const stage = vi
    .fn()
    .mockResolvedValueOnce({ fileName: "a.md", contentType: "x", size: 1 })
    .mockRejectedValueOnce(new ChatAnswerFileError("FILE_INVALID" as never))
    .mockRejectedValueOnce(new Error("boom"));
  const registry = createPicaTools(inputWith({ answerFiles: { stage } }));
  const call = { fileName: "a.md", content: "abc" };

  await invoke(registry, "chat_file_create", call);
  const refused = await invoke(registry, "chat_file_create", call);

  expect(stage.mock.calls[0]?.[0]).toMatchObject({ runId: "r1" });
  expect(refused).toEqual({ ok: false, result: null, error: "FILE_INVALID" });
  await expect(invoke(registry, "chat_file_create", call)).rejects.toThrow(
    "boom",
  );
});

it("refuses a file over the step limit or without a store", async () => {
  const input = inputWith({ answerFiles: { stage: vi.fn() } });
  const state = createPicaToolState();
  const registry = createPicaTools(input, state);
  const call = { fileName: "a.md", content: "abc" };

  state.budget.calls = CHAT_MAXIMUM_ACTIONS;
  const limited = await invoke(registry, "chat_file_create", call);
  state.budget.calls = 0;
  (input as { answerFiles?: unknown }).answerFiles = undefined;
  const missing = await invoke(registry, "chat_file_create", call);

  expect(limited.error).toBe("STEP_LIMIT");
  expect(missing.error).toBe("FAILED");
});

it("registers the tools a job of an agent employee provides", async () => {
  const attachHostFile = vi.fn();
  const agentChat = {};
  const agentDeletions = {};
  const recipes = {};
  const repositoryReads = {};
  const input = inputWith(
    { attachHostFile, agentChat, agentDeletions, recipes },
    { repositoryReads: () => repositoryReads },
  );

  const registry = createPicaTools(input);

  expect(mocks.registerPicaEmployeeTools).toHaveBeenCalledWith(
    registry,
    input,
    expect.any(Function),
  );
  expect(mocks.registerPicaRecipeTool).toHaveBeenCalledOnce();
  expect(mocks.observePicaToolUse).toHaveBeenCalledWith(registry, recipes);
  const [, repository] = mocks.registerPicaRepositoryTools.mock.calls[0] as [
    unknown,
    { service: unknown; spend: () => boolean },
  ];
  expect(repository.service).toBe(repositoryReads);
  expect(repository.spend()).toBe(true);
  const spendEmployee = mocks.registerPicaEmployeeTools.mock
    .calls[0]?.[2] as () => boolean;
  expect(spendEmployee()).toBe(true);
  const [, recipeOptions, spendRecipe] = mocks.registerPicaRecipeTool.mock
    .calls[0] as [
    unknown,
    { authorize: unknown; recipes: unknown },
    () => boolean,
  ];
  expect(recipeOptions.recipes).toBe(recipes);
  expect(spendRecipe()).toBe(true);
  const [, deletions, spendDeletion] = mocks.registerPicaAgentDeletionTools.mock
    .calls[0] as [unknown, unknown, () => boolean];
  expect(deletions).toBe(agentDeletions);
  expect(spendDeletion()).toBe(true);

  const host = mocks.registerPicaHostFileTools.mock.calls[0]?.[1] as {
    attach: unknown;
    admit: (scope: RuntimeExecutionContext) => Promise<boolean>;
  };
  expect(host.attach).toBe(attachHostFile);
  await expect(host.admit(context())).resolves.toBe(true);

  const chat = mocks.registerPicaChatTools.mock.calls[0]?.[1] as {
    chat: unknown;
    authorize: unknown;
    spend: () => boolean;
    searchTargets: (userId: string, parameters: unknown) => Promise<unknown>;
  };
  expect(chat.chat).toBe(agentChat);
  expect(chat.spend()).toBe(true);
  await chat.searchTargets("u9", { q: "x" });
  expect(input.tools.run).toHaveBeenCalledWith(
    "u9",
    { operation: "assignment.targets.search", parameters: { q: "x" } },
    null,
  );
});

it("ignores a failed write whatever the key order of its parameters", async () => {
  const input = inputWith();
  vi.mocked(input.tools.run).mockResolvedValue({ ok: false, error: "BAD" });
  const registry = createPicaTools(input);

  await invoke(registry, "tickets_archive_selection", {
    ticketIds: ["a", "b"],
    selectionToken: "a".repeat(64),
    confirmed: true,
  });
  const again = await invoke(registry, "tickets_archive_selection", {
    confirmed: true,
    selectionToken: "a".repeat(64),
    ticketIds: ["a", "b"],
  });

  expect(again.error).toBe("RETRY_REFUSED");
});

it("sorts the parameters of a write that were given in ascending order", async () => {
  const input = inputWith();
  vi.mocked(input.tools.run).mockResolvedValue({ ok: false, error: "BAD" });
  const registry = createPicaTools(input);
  const call = { ticketId: "t1", expectedParentId: null, parentId: "p1" };

  await invoke(registry, "tickets_set_parent", call);
  const again = await invoke(registry, "tickets_set_parent", call);

  expect(again.error).toBe("RETRY_REFUSED");
});
