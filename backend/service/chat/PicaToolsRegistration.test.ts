import { beforeEach, expect, it, vi } from "vitest";

import { PICA_NATIVE_OPERATIONS, createPicaTools } from "./PicaTools";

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

function browsers(): NonNullable<PicaToolsInput["agentBrowsers"]> {
  const value: object = {};
  return value as NonNullable<PicaToolsInput["agentBrowsers"]>;
}

function toolkit(
  policy: Record<string, string>,
  interactions = true,
): NonNullable<PicaToolsInput["toolkit"]> {
  return {
    job: { agentId: "agent-1", policy, interactions },
  } as unknown as NonNullable<PicaToolsInput["toolkit"]>;
}

function admin(
  overrides: Record<string, unknown> = {},
): NonNullable<PicaToolsInput["adminTools"]> {
  return {
    gate: vi.fn(),
    hasStorage: vi.fn(() => true),
    isAdministrator: vi.fn(async () => true),
    runPrivileged: vi.fn(
      async (
        call: unknown,
        scope: RuntimeExecutionContext,
        work: (guarded: RuntimeExecutionContext) => Promise<PicaToolOutcome>,
      ) => work(scope),
    ),
    ...overrides,
  } as unknown as NonNullable<PicaToolsInput["adminTools"]>;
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

it("lets an administrator write in read mode and nobody else", async () => {
  const withAdmin = inputWith({
    toolkit: toolkit({ pages: "read" }),
    adminTools: admin(),
    message: "ok",
    planTurnId: "turn-1",
    confirmationText: "yes",
  });
  const withoutAdmin = inputWith({ toolkit: toolkit({ pages: "read" }) });
  const writer = createPicaTools(withAdmin);

  await invoke(writer, "tickets_delete", { ticketId: "t1" });
  await invoke(writer, "projects_list", {});
  await invoke(createPicaTools(withoutAdmin), "tickets_delete", {
    ticketId: "t1",
  });
  await invoke(
    createPicaTools(inputWith({ toolkit: toolkit({ pages: "write" }) })),
    "tickets_delete",
    { ticketId: "t1" },
  );

  const calls = mocks.guardPagesOperation.mock.calls.map(
    ([, call]) => call as { canWritePages: boolean; turn: unknown },
  );
  expect(calls.map(({ canWritePages }) => canWritePages)).toEqual([
    true,
    false,
    false,
    false,
  ]);
  expect(calls[0]?.turn).toEqual({ id: "turn-1", message: "yes" });
  expect(withAdmin.adminTools?.isAdministrator).toHaveBeenCalledOnce();
});

it("treats an operation outside the catalog as a write for the guard", async () => {
  const input = inputWith({
    toolkit: toolkit({ pages: "read" }),
    adminTools: admin(),
    message: "hello",
  });
  createPicaTools(input);
  const options = mocks.registerPicaOperatorTools.mock.calls[0]?.[1] as {
    run: (
      entry: { operation: string },
      parameters: Record<string, unknown>,
      scope: RuntimeExecutionContext,
    ) => Promise<PicaToolOutcome>;
  };

  const outcome = await options.run(
    { operation: "custom.operation" },
    {},
    context(),
  );

  expect(outcome.error).toBe("FORBIDDEN");
  expect(mocks.guardPagesOperation.mock.calls[0]?.[1]).toMatchObject({
    canWritePages: true,
    turn: { message: "hello" },
  });
});

it("registers administrator tools, browser and storage without a toolkit", async () => {
  const runAdmin = vi.fn(async () => OK);
  const service = admin();
  const input = inputWith(
    { adminTools: service, message: "do it", planTurnId: "turn-2" },
    { runAdmin },
  );

  createPicaTools(input);

  expect(mocks.registerPicaAdminTools).toHaveBeenCalledOnce();
  expect(mocks.registerPicaBrowserTools).toHaveBeenCalledOnce();
  expect(mocks.registerPicaStorageTools).toHaveBeenCalledOnce();
  const spendAdmin = mocks.registerPicaAdminTools.mock
    .calls[0]?.[2] as () => boolean;
  const storage = mocks.registerPicaStorageTools.mock.calls[0]?.[1] as {
    spend: () => boolean;
    turn: (scope: RuntimeExecutionContext) => Promise<unknown>;
  };
  expect(spendAdmin()).toBe(true);
  expect(storage.spend()).toBe(true);
  await expect(storage.turn(context())).resolves.toEqual({
    message: "do it",
    id: "turn-2",
    confirmation: "word",
  });
  expect(input.tools.run).not.toHaveBeenCalled();

  const operator = mocks.registerPicaOperatorTools.mock.calls[0]?.[1] as {
    native: unknown;
    run: (
      entry: { operation: string },
      parameters: Record<string, unknown>,
      scope: RuntimeExecutionContext,
    ) => Promise<PicaToolOutcome>;
  };
  expect(operator.native).toBe(PICA_NATIVE_OPERATIONS);
  await operator.run({ operation: "admin.users.list" }, { q: 1 }, context());
  expect(runAdmin).toHaveBeenCalledWith(
    { operation: "admin.users.list", parameters: { q: 1 } },
    expect.anything(),
    { message: "do it", id: "turn-2", confirmation: "word" },
  );
});

it("falls back to an empty message and refuses privileged calls without runner", async () => {
  const runAdmin = vi.fn(async () => OK);
  const withRunner = inputWith({ adminTools: admin() }, { runAdmin });
  const without = inputWith({
    adminTools: admin(),
    agentBrowsers: browsers(),
  });

  createPicaTools(withRunner);
  createPicaTools(without);
  const [first, second] = mocks.registerPicaOperatorTools.mock.calls.map(
    ([, options]) =>
      options as {
        run: (
          entry: { operation: string },
          parameters: Record<string, unknown>,
          scope: RuntimeExecutionContext,
        ) => Promise<PicaToolOutcome>;
      },
  );

  await first?.run({ operation: "admin.users.list" }, {}, context());
  const refused = await second?.run(
    { operation: "admin.users.list" },
    {},
    context(),
  );

  expect(runAdmin).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
    message: "",
    id: undefined,
    confirmation: "word",
  });
  expect(refused).toEqual({ ok: false, result: null, error: "FORBIDDEN" });
  expect(mocks.registerPicaBrowserTools).toHaveBeenCalledOnce();
});

it("skips storage when the service has none and every group when pages are off", () => {
  createPicaTools(
    inputWith({ adminTools: admin({ hasStorage: () => false }) }),
  );
  expect(mocks.registerPicaStorageTools).not.toHaveBeenCalled();
  expect(mocks.registerPicaOperatorTools).toHaveBeenCalledOnce();

  vi.clearAllMocks();
  createPicaTools(
    inputWith({ adminTools: admin(), toolkit: toolkit({ pages: "off" }) }),
  );
  expect(mocks.registerPicaOperatorTools).not.toHaveBeenCalled();
  expect(mocks.registerPicaAdminTools).not.toHaveBeenCalled();
});

it("leaves the administrator and storage tools to the toolkit of a job", () => {
  createPicaTools(
    inputWith({ adminTools: admin(), toolkit: toolkit({ pages: "write" }) }),
  );

  expect(mocks.registerPicaAdminTools).not.toHaveBeenCalled();
  expect(mocks.registerPicaBrowserTools).not.toHaveBeenCalled();
  expect(mocks.registerPicaStorageTools).not.toHaveBeenCalled();
  expect(mocks.registerPicaOperatorTools).toHaveBeenCalledOnce();
});

it("registers the toolkit with its policy and audit", async () => {
  const binding = toolkit({ pages: "write" });
  const input = inputWith({
    toolkit: binding,
    hasPagesAdministratorAccess: true,
    message: "go",
  });

  const registry = createPicaTools(input);

  expect(mocks.applyAgentToolPolicy).toHaveBeenCalledWith(
    registry,
    binding.job.policy,
    true,
  );
  expect(mocks.auditAgentToolCalls).toHaveBeenCalledWith(registry, "agent-1");
  const options = mocks.registerAgentToolkitTools.mock.calls[0]?.[1] as {
    turn: unknown;
    admit: (scope: RuntimeExecutionContext) => Promise<boolean>;
  };
  expect(options.turn).toEqual({ message: "go" });
  await expect(options.admit(context())).resolves.toBe(true);
  expect(input.authorize).toHaveBeenCalledOnce();
});

it("registers the own browser with and without a guard", async () => {
  const own = browsers();
  createPicaTools(inputWith({ agentBrowsers: own }));
  createPicaTools(
    inputWith({
      agentBrowsers: own,
      toolkit: toolkit({ pages: "write" }),
      confirmationText: "yes",
    }),
  );
  const [plain, guarded] = mocks.registerAgentBrowserTools.mock.calls as [
    unknown,
    unknown,
    () => boolean,
    unknown,
  ][];
  const guard = guarded?.[3] as (
    tool: string,
    parameters: unknown,
    scope: RuntimeExecutionContext,
  ) => unknown;
  mocks.guardBrowserCall.mockReturnValue("guarded");

  expect(plain?.[3]).toBeUndefined();
  expect(plain?.[2]()).toBe(true);
  expect(guard("browser_click", { a: 1 }, context())).toBe("guarded");
  expect(mocks.guardBrowserCall.mock.calls[0]?.[1]).toMatchObject({
    tool: "browser_click",
    turn: { message: "yes" },
  });
});

it("counts the calls of the visual browser against the budget", () => {
  createPicaTools(inputWith({ adminTools: admin() }));
  const spendBrowser = mocks.registerPicaBrowserTools.mock
    .calls[0]?.[2] as () => boolean;

  expect(spendBrowser()).toBe(true);
});

it("sends plan and storage turns with an empty message when there is none", async () => {
  const runPlan = vi.fn(async () => OK);
  const input = inputWith({ adminTools: admin() }, { runPlan });
  createPicaTools(input);
  const storage = mocks.registerPicaStorageTools.mock.calls[0]?.[1] as {
    turn: (scope: RuntimeExecutionContext) => Promise<unknown>;
  };

  await operationDispatch()("plans.play", {}, context());
  await expect(storage.turn(context())).resolves.toMatchObject({ message: "" });

  expect(runPlan).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
    message: "",
    id: undefined,
    confirmation: "word",
  });
});

it("skips the toolkit registration when the toolkit is gone by then", () => {
  const binding = toolkit({ pages: "write" });
  const input = inputWith();
  // The toolkit is read three times before the registration decides on it.
  let reads = 0;
  Object.defineProperty(input, "toolkit", {
    get: () => (reads++ < 3 ? binding : undefined),
  });

  createPicaTools(input);

  expect(mocks.registerAgentToolkitTools).not.toHaveBeenCalled();
});
