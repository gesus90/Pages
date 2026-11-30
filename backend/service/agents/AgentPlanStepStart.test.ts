import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentRunOptionsFor,
  isAcpProvider,
} from "@/definition/AgentConfiguration";

import { bindAgentParameters } from "./AgentParameterBinding";
import { prepareGroupParameters } from "./AgentPlanGroupParameters";
import { planStepDirectory } from "./AgentPlanSnapshot";
import { AgentPlanStepStart } from "./AgentPlanStepStart";

import type { Mock } from "vitest";
import type { AgentPlanNode, AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentReferenceResolvers } from "./AgentParameterBinding";
import type {
  AgentPlanSnapshot,
  AgentPlanStepSnapshot,
} from "./AgentPlanSnapshot";

vi.mock("@/backend/logging/Logger", () => ({
  withLogContext: (logContext: unknown, work: () => unknown) => work(),
}));
vi.mock("@/definition/AgentConfiguration", () => ({
  agentRunOptionsFor: vi.fn(),
  isAcpProvider: vi.fn(),
}));
vi.mock("@/definition/AgentParameters", () => ({
  placeholderNames: (text: string) =>
    [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]),
  scanAgentPlaceholders: (text: string) => ({
    hasUnsupportedRunNotes: text.includes("RUNNOTES"),
    placeholders: [...text.matchAll(/\{\{(\w+)\}\}/g)],
  }),
}));
vi.mock("./AgentParameterBinding", () => ({ bindAgentParameters: vi.fn() }));
vi.mock("./AgentPlanGroupParameters", () => ({
  prepareGroupParameters: vi.fn(),
}));
vi.mock("./AgentPlanParameterContext", () => ({
  validatePlanParameterContext: vi.fn(),
}));
vi.mock("./AgentPlanSnapshot", () => ({ planStepDirectory: vi.fn() }));
vi.mock("./invocation/AgentPlanPortText", () => ({
  portText: vi.fn(() => "port text"),
}));

/** Narrows a deliberately partial test double to the type the code under test expects. */
function cast<T>(value: unknown): T {
  return value as T;
}

type Item = Record<string, unknown>;

interface Dependencies {
  codexBudget: { requireAvailable: Mock };
  profiles: { resolveDefinition: Mock };
  parameters: { prepare: Mock; readTicketAssets?: Mock };
  access: { require: Mock };
  tasks: { snapshot: Mock };
  files: { read: Mock } | undefined;
  github: { resolve: Mock; resolveBridge?: Mock } | undefined;
}

const dependencies: Dependencies = {
  codexBudget: { requireAvailable: vi.fn() },
  profiles: { resolveDefinition: vi.fn() },
  parameters: { prepare: vi.fn(), readTicketAssets: vi.fn() },
  access: { require: vi.fn() },
  tasks: { snapshot: vi.fn() },
  files: { read: vi.fn() },
  github: { resolve: vi.fn(), resolveBridge: vi.fn() },
};

function starter(overrides: Item = {}): AgentPlanStepStart {
  return new AgentPlanStepStart(cast<never>({ ...dependencies, ...overrides }));
}

function stepOf(overrides: Item = {}): AgentPlanStepSnapshot {
  return {
    step: {
      id: "step",
      agentId: "agent",
      personalAgentId: null,
      configuration: undefined,
      instruction: "Do it",
      bindings: {},
    },
    provider: "claude_code",
    model: "model",
    reasoningEffort: "high",
    connectionId: undefined,
    taskIds: [],
    revision: 3,
    template: {
      markdown: "Template",
      parameters: [],
      directoryParameter: null,
    },
    prepared: {
      parameters: { values: { base: "v" }, assetInputs: [] },
      workspace: { id: "workspace-id" },
      tickets: undefined,
      references: [],
      wiki: {},
    },
    ...overrides,
  } as unknown as AgentPlanStepSnapshot;
}

const run = { id: "run", userId: "user", steps: [] } as unknown as AgentPlanRun;
const snapshot = {
  plan: { id: "plan", projectId: "project", workspaceId: "workspace" },
  steps: [],
} as unknown as AgentPlanSnapshot;

function resolved(overrides: Item = {}): Item {
  return {
    assignment: {
      connection: { id: "connection", provider: "claude_code" },
      model: "model",
      reasoningEffort: "high",
      ...overrides,
    },
  };
}

function live(overrides: Item = {}): Item {
  return { parameters: { assetInputs: [] }, ...overrides };
}

async function prepare(
  step = stepOf(),
  start: AgentPlanStepStart = starter(),
): ReturnType<AgentPlanStepStart["prepare"]> {
  return start.prepare(run, snapshot, step);
}

function providerIs(provider: string): void {
  dependencies.profiles.resolveDefinition.mockResolvedValue(
    resolved({ connection: { id: "connection", provider } }),
  );
}

function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => (error as { code?: string }).code,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  dependencies.files = undefined;
  dependencies.github = { resolve: vi.fn(), resolveBridge: vi.fn() };
  dependencies.profiles.resolveDefinition.mockResolvedValue(resolved());
  dependencies.parameters.prepare.mockResolvedValue(live());
  vi.mocked(agentRunOptionsFor).mockReturnValue(
    cast<never>({
      timeoutMinutes: 2,
      access: "readonly",
    }),
  );
  vi.mocked(isAcpProvider).mockReturnValue(true);
  vi.mocked(planStepDirectory).mockReturnValue(null);
  vi.mocked(bindAgentParameters).mockImplementation((async (template: {
    markdown: string;
  }) => ({
    markdown: template.markdown,
    assetInputs: [],
  })) as never);
});

describe("control and group preparation", () => {
  it.each([
    "start",
    "end",
    "loop",
    "stack",
    "decision",
    "swarm",
    "jump",
    "signal",
  ])("accepts a %s node", async (type) => {
    await expect(
      starter().control(run, snapshot, cast<AgentPlanNode>({ type })),
    ).resolves.toBeUndefined();
    expect(dependencies.access.require).toHaveBeenCalledWith("user", "plan");
  });

  it("refuses a node that needs a session", async () => {
    await expect(
      failure(
        starter().control(
          run,
          snapshot,
          cast<AgentPlanNode>({ type: "agent" }),
        ),
      ),
    ).resolves.toBe("plan_invalid");
  });

  it("freezes group parameters after the access check", async () => {
    vi.mocked(prepareGroupParameters).mockResolvedValue("frozen" as never);
    await expect(starter().prepareGroup(run, snapshot, "group")).resolves.toBe(
      "frozen",
    );
    expect(prepareGroupParameters).toHaveBeenCalledWith(
      expect.anything(),
      run,
      snapshot,
      "group",
    );
  });
});

describe("prepare", () => {
  it("refuses run notes", async () => {
    const step = stepOf({
      step: { ...stepOf().step, instruction: "RUNNOTES" },
    });
    await expect(failure(prepare(step))).resolves.toBe("run_notes_unsupported");
  });

  it("prepares the input of a node", async () => {
    vi.mocked(planStepDirectory).mockReturnValue(
      cast<never>({
        id: "dir",
        path: "/work",
      }),
    );
    const prepared = await prepare();
    expect(prepared.input).toMatchObject({
      userId: "user",
      directory: "/work",
      runnerWorkspaceId: "dir",
      runnerTimeoutSeconds: 120,
      prompt: "Template\n\nDo it",
    });
    expect(prepared.instruction).toBe("Do it");
    expect(prepared.definition).toBeNull();
    expect(prepared.options).toEqual({ timeoutMinutes: 2, access: "readonly" });
    expect(prepared.input).not.toHaveProperty("ticketInputs");
  });

  it("falls back to the workspace of the prepared step", async () => {
    const prepared = await prepare();
    expect(prepared.input).toMatchObject({
      directory: null,
      runnerWorkspaceId: "workspace-id",
    });
  });

  it("snapshots the bound tickets", async () => {
    await prepare(stepOf({ taskIds: ["t1", "t2"] }));
    expect(dependencies.tasks.snapshot).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["connection", { connectionId: "other" }, {}],
    [
      "provider",
      {},
      { connection: { id: "connection", provider: "codex_cli" } },
    ],
    ["model", { model: "other" }, {}],
    ["effort", { reasoningEffort: "low" }, {}],
  ])("refuses a changed %s", async (label, stepChange, assignment) => {
    dependencies.profiles.resolveDefinition.mockResolvedValue(
      resolved(assignment),
    );
    await expect(failure(prepare(stepOf(stepChange)))).resolves.toBe(
      "plan_context_changed",
    );
  });

  it("accepts a matching pinned connection", async () => {
    await expect(
      prepare(stepOf({ connectionId: "connection" })),
    ).resolves.toBeDefined();
  });
});

describe("definition files", () => {
  beforeEach(() => {
    dependencies.files = { read: vi.fn() };
  });

  const document = (overrides: Item = {}): Item => ({
    revision: 3,
    path: "AGENT.md",
    configuration: {
      markdown: "From file",
      parameters: [],
      directoryParameter: null,
      ...cast<Item>(overrides.configuration),
    },
    ...cast<Item>(overrides.document),
  });

  it("uses the frozen template without a file reader or with a configuration", async () => {
    dependencies.files = undefined;
    expect((await prepare()).definition).toBeNull();
    dependencies.files = { read: vi.fn() };
    const step = stepOf({ step: { ...stepOf().step, configuration: {} } });
    expect((await prepare(step)).definition).toBeNull();
    expect(dependencies.files.read).not.toHaveBeenCalled();
  });

  it("reads a matching AGENT.md", async () => {
    dependencies.files?.read.mockResolvedValue(document());
    const prepared = await prepare();
    expect(prepared.definition).toEqual({ path: "AGENT.md", revision: 3 });
    expect(prepared.input.prompt).toBe("From file\n\nDo it");
  });

  it("keeps the run options of the file", async () => {
    const template = {
      markdown: "T",
      parameters: [],
      directoryParameter: null,
      run: { a: 1 },
    };
    dependencies.files?.read.mockResolvedValue(
      document({ configuration: { run: { a: 1 } } }),
    );
    await prepare(stepOf({ template }));
    expect(agentRunOptionsFor).toHaveBeenCalledWith("claude_code", { a: 1 });
  });

  it.each([
    ["revision", { document: { revision: 4 } }],
    ["parameters", { configuration: { parameters: [{ name: "x" }] } }],
    ["directory", { configuration: { directoryParameter: "dir" } }],
    ["run options", { configuration: { run: { a: 1 } } }],
  ])("refuses a changed %s", async (label, change) => {
    dependencies.files?.read.mockResolvedValue(document(change));
    await expect(failure(prepare())).resolves.toBe("plan_definition_changed");
  });
});

describe("prompt binding", () => {
  it("binds the instruction on OpenCode and checks for leftovers", async () => {
    vi.mocked(bindAgentParameters)
      .mockResolvedValueOnce(
        cast<never>({
          markdown: "assignment",
          assetInputs: [],
        }),
      )
      .mockResolvedValueOnce(
        cast<never>({
          markdown: "bound instruction",
          assetInputs: [],
        }),
      );
    providerIs("opencode");
    const prepared = await prepare(stepOf({ provider: "opencode" }));
    expect(prepared.input.prompt).toBe("assignment");
    expect(prepared.instruction).toBe("bound instruction");
    expect(vi.mocked(bindAgentParameters).mock.calls[0][0].markdown).toContain(
      "# Pages plan assignment",
    );
  });

  it("refuses an unresolved placeholder on OpenRouter", async () => {
    vi.mocked(bindAgentParameters).mockResolvedValue(
      cast<never>({
        markdown: "left {{open}}",
        assetInputs: [],
      }),
    );
    providerIs("openrouter");
    await expect(
      failure(prepare(stepOf({ provider: "openrouter" }))),
    ).resolves.toBe("plan_placeholder_unresolved");
  });

  it("collects the placeholders of the instruction on OpenCode", async () => {
    const step = stepOf({
      provider: "opencode",
      step: {
        ...stepOf().step,
        instruction: "use {{result}}",
        bindings: { result: { kind: "port" }, other: { kind: "port" } },
      },
    });
    providerIs("opencode");
    vi.mocked(bindAgentParameters).mockResolvedValue(
      cast<never>({
        markdown: "clean",
        assetInputs: [],
      }),
    );
    await prepare(step);
    expect(vi.mocked(bindAgentParameters).mock.calls[0][1]).toMatchObject({
      result: { type: "text", text: "port text" },
    });
    expect(vi.mocked(bindAgentParameters).mock.calls[0][1]).not.toHaveProperty(
      "other",
    );
  });
});

describe("pinned assets", () => {
  it("prefers the pinned snapshot of an asset input", async () => {
    const input = (id: string, parameter = "p"): Item => ({
      parameter,
      ticket: { id, assets: [] },
    });
    vi.mocked(bindAgentParameters).mockResolvedValue(
      cast<never>({
        markdown: "m",
        assetInputs: [input("a"), input("b"), input("c", "q"), input("d")],
      }),
    );
    const pinned = (id: string, snapshots: unknown, parameter = "p"): Item => ({
      parameter,
      ticket: { id, assets: ["x"] },
      snapshots,
    });
    dependencies.parameters.prepare.mockResolvedValue(
      live({
        parameters: {
          assetInputs: [
            pinned("a", []),
            pinned("b", undefined),
            pinned("c", []),
          ],
        },
      }),
    );
    const prepared = await prepare();
    expect(prepared.input.ticketInputs?.[0]).toMatchObject({
      ticket: { assets: ["x"] },
    });
    expect(prepared.input.ticketInputs?.[1]).toMatchObject({
      ticket: { assets: [] },
    });
    expect(prepared.input.ticketInputs?.[2]).toMatchObject({
      parameter: "q",
      ticket: { assets: [] },
    });
    expect(prepared.input.ticketInputs?.[3]).toMatchObject({
      ticket: { id: "d" },
    });
  });
});

function referencesOf(): AgentReferenceResolvers {
  return vi.mocked(bindAgentParameters).mock.calls[0][2];
}

describe("references", () => {
  it("reads tickets from the frozen group, live data or pinned assets", async () => {
    dependencies.parameters.prepare.mockResolvedValue(
      live({
        tickets: {
          live: { id: "live", assets: ["own"] },
          both: { id: "both" },
        },
        parameters: {
          assetInputs: [
            { snapshots: [], ticket: { id: "live", assets: ["pinned"] } },
            { snapshots: undefined, ticket: { id: "both", assets: ["x"] } },
          ],
        },
      }),
    );
    const step = stepOf({
      groupId: "group",
      prepared: {
        ...stepOf().prepared,
        tickets: { frozen: { id: "frozen" }, both: { id: "both-frozen" } },
      },
    });
    await prepare(step);
    const { ticket } = referencesOf();
    await expect(ticket?.("frozen")).resolves.toEqual({ id: "frozen" });
    await expect(ticket?.("live")).resolves.toEqual({
      id: "live",
      assets: ["pinned"],
    });
    await expect(ticket?.("both")).resolves.toEqual({ id: "both-frozen" });
    await expect(ticket?.("none")).rejects.toMatchObject({
      code: "parameter_ticket_unavailable",
    });
    expect(referencesOf().allowIncomplete).toBe(true);
  });

  it("ignores the frozen tickets of a step outside a group", async () => {
    dependencies.parameters.prepare.mockResolvedValue(
      live({ tickets: { a: { id: "live-a" } } }),
    );
    await prepare(
      stepOf({
        prepared: { ...stepOf().prepared, tickets: { a: { id: "frozen" } } },
      }),
    );
    await expect(referencesOf().ticket?.("a")).resolves.toEqual({
      id: "live-a",
    });
  });

  it("reads workspace, wiki and asset references", async () => {
    dependencies.parameters.prepare.mockResolvedValue(
      live({ assets: { file: { name: "f" } } }),
    );
    await prepare(
      stepOf({
        prepared: {
          ...stepOf().prepared,
          references: [{ id: "ref" }],
          wiki: { page: { title: "P" } },
        },
      }),
    );
    const references = referencesOf();
    await expect(references.workspace?.("ref")).resolves.toEqual({ id: "ref" });
    await expect(references.workspace?.("x")).rejects.toMatchObject({
      code: "plan_context_changed",
    });
    await expect(references.wiki?.("page")).resolves.toEqual({ title: "P" });
    await expect(references.wiki?.("x")).rejects.toMatchObject({
      code: "plan_binding_invalid",
    });
    await expect(references.asset?.("file")).resolves.toEqual({ name: "f" });
    await expect(references.asset?.("x")).rejects.toMatchObject({
      code: "plan_asset_missing",
    });
  });

  it("refuses an asset when none were described", async () => {
    await prepare();
    await expect(referencesOf().asset?.("x")).rejects.toMatchObject({
      code: "plan_asset_missing",
    });
  });
});
