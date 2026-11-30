import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentRunOptionsFor,
  isAcpProvider,
} from "@/definition/AgentConfiguration";

import { bindAgentParameters } from "./AgentParameterBinding";
import { planStepDirectory } from "./AgentPlanSnapshot";
import { AgentPlanStepStart } from "./AgentPlanStepStart";
import { validatePlanParameterContext } from "./AgentPlanParameterContext";

import type { Mock } from "vitest";
import type { AgentPlanRun } from "@/definition/AgentPlan";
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

function providerIs(provider: string): void {
  dependencies.profiles.resolveDefinition.mockResolvedValue(
    resolved({ connection: { id: "connection", provider } }),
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

function prepareInput(
  step = stepOf(),
): ReturnType<AgentPlanStepStart["prepare"]> {
  return starter().prepare(run, snapshot, step);
}

describe("beforeStart", () => {
  it("rechecks access, the model context and the tickets", async () => {
    const prepared = await prepareInput(stepOf({ taskIds: ["t1"] }));
    vi.clearAllMocks();
    dependencies.profiles.resolveDefinition.mockResolvedValue(resolved());
    dependencies.parameters.prepare.mockResolvedValue(live());
    await prepared.input.beforeStart?.();
    expect(dependencies.access.require).toHaveBeenCalledWith("user", "plan");
    expect(validatePlanParameterContext).toHaveBeenCalled();
    expect(dependencies.tasks.snapshot).toHaveBeenCalledTimes(1);
    expect(dependencies.codexBudget.requireAvailable).not.toHaveBeenCalled();
  });

  it.each([
    [
      "connection",
      resolved({ connection: { id: "other", provider: "claude_code" } }),
    ],
    ["model", resolved({ model: "other" })],
    ["effort", resolved({ reasoningEffort: "low" })],
    [
      "provider",
      resolved({ connection: { id: "connection", provider: "codex_cli" } }),
    ],
  ])("refuses a changed %s", async (label, current) => {
    const prepared = await prepareInput();
    dependencies.profiles.resolveDefinition.mockResolvedValue(current);
    await expect(prepared.input.beforeStart?.()).rejects.toMatchObject({
      code: "plan_context_changed",
    });
  });

  it("checks the Codex budget with the personal agent or the agent", async () => {
    providerIs("codex_cli");
    const step = stepOf({ provider: "codex_cli" });
    const prepared = await prepareInput(step);
    await prepared.input.beforeStart?.();
    expect(dependencies.codexBudget.requireAvailable).toHaveBeenLastCalledWith(
      "agent",
      undefined,
    );
    const personal = stepOf({
      provider: "codex_cli",
      step: { ...stepOf().step, personalAgentId: "mine" },
    });
    await (await prepareInput(personal)).input.beforeStart?.();
    expect(dependencies.codexBudget.requireAvailable).toHaveBeenLastCalledWith(
      "mine",
      undefined,
    );
  });

  it("runs without a Codex budget service", async () => {
    providerIs("codex_cli");
    const prepared = await starter({ codexBudget: undefined }).prepare(
      run,
      snapshot,
      stepOf({ provider: "codex_cli" }),
    );
    await expect(prepared.input.beforeStart?.()).resolves.toBeUndefined();
  });
});

describe("ticket assets", () => {
  const inputs = [{ parameter: "p", ticket: { id: "t", assets: [] } }];

  beforeEach(() => {
    vi.mocked(bindAgentParameters).mockResolvedValue(
      cast<never>({
        markdown: "m",
        assetInputs: inputs,
      }),
    );
  });

  it("delivers the assets after the access check", async () => {
    dependencies.parameters.readTicketAssets?.mockResolvedValue("assets");
    const prepared = await prepareInput();
    expect(prepared.input.ticketInputs).toEqual(inputs);
    await expect(prepared.input.readTicketAssets?.()).resolves.toBe("assets");
    expect(dependencies.parameters.readTicketAssets).toHaveBeenCalledWith(
      "user",
      inputs,
    );
  });

  it("refuses a service that cannot transfer them", async () => {
    dependencies.parameters.readTicketAssets = undefined;
    const prepared = await prepareInput();
    await expect(prepared.input.readTicketAssets?.()).rejects.toMatchObject({
      code: "parameter_asset_transfer_unsupported",
    });
  });
});

interface GitInput {
  readonly github: () => Promise<unknown>;
  readonly gitBridge: () => Promise<unknown>;
}

describe("Git access", () => {
  const directory = { id: "dir", path: "/work" };

  async function inputOf(step = stepOf(), access = "yolo"): Promise<GitInput> {
    vi.mocked(agentRunOptionsFor).mockReturnValue(
      cast<never>({
        timeoutMinutes: 1,
        access,
      }),
    );
    return cast<GitInput>((await prepareInput(step)).input);
  }

  beforeEach(() => {
    vi.mocked(planStepDirectory).mockReturnValue(directory as never);
  });

  it.each([
    [
      "no credentials",
      () => {
        dependencies.github = undefined;
      },
      "yolo",
    ],
    [
      "no directory",
      () => vi.mocked(planStepDirectory).mockReturnValue(null),
      "yolo",
    ],
    [
      "a non-ACP provider",
      () => vi.mocked(isAcpProvider).mockReturnValue(false),
      "yolo",
    ],
    ["read-only access", () => undefined, "readonly"],
  ])("gives none with %s", async (label, arrange, access) => {
    arrange();
    const input = await inputOf(stepOf(), access);
    expect(input.github).toBeUndefined();
    expect(input.gitBridge).toBeUndefined();
  });

  it("resolves credentials and the bridge of a YOLO step", async () => {
    dependencies.github?.resolve.mockResolvedValue("access");
    dependencies.github?.resolveBridge?.mockResolvedValue("grant");
    const input = await inputOf();
    await expect(input.github()).resolves.toBe("access");
    await expect(input.gitBridge()).resolves.toBe("grant");
    expect(dependencies.github?.resolve).toHaveBeenCalledWith(
      "user",
      directory,
    );
    expect(dependencies.github?.resolveBridge).toHaveBeenCalledWith(
      "user",
      directory,
      {
        planId: "plan",
        stepId: "step",
      },
    );
  });

  it("gives no bridge to a group step or without a bridge resolver", async () => {
    expect(
      (await inputOf(stepOf({ groupId: "group" }))).gitBridge,
    ).toBeUndefined();
    dependencies.github = { resolve: vi.fn() };
    expect((await inputOf()).gitBridge).toBeUndefined();
  });

  it("answers without a grant when the resolver disappears", async () => {
    const github: NonNullable<Dependencies["github"]> = {
      resolve: vi.fn(),
      resolveBridge: vi.fn(),
    };
    dependencies.github = github;
    const input = await inputOf();
    delete github.resolveBridge;
    await expect(input.gitBridge()).resolves.toBeNull();
  });
});

const result = (overrides: Item = {}): Item => ({
  step: {
    ...stepOf().step,
    instruction: "x",
    bindings: { answer: { kind: "result", stepId: "src" } },
  },
  template: {
    markdown: "{{answer}}",
    parameters: [],
    directoryParameter: null,
  },
  ...overrides,
});

function valuesOf(): Item {
  return vi.mocked(bindAgentParameters).mock.calls[0][1] as Item;
}

async function start(
  step: Item,
  steps: Item[] = [],
  source?: Item,
): Promise<void> {
  const state = {
    ...run,
    steps,
  } as unknown as AgentPlanRun;
  await starter().prepare(
    state,
    {
      ...snapshot,
      steps: source ? [source] : [],
    } as unknown as AgentPlanSnapshot,
    stepOf(step),
  );
}

const source = (assetInputs: Item[] | undefined): Item => ({
  step: { id: "src" },
  prepared: { parameters: { assetInputs } },
});

const asset = (id: string, assets: unknown[], owner = "ticket"): Item => ({
  ticket: { id, assets },
  owner,
});

describe("result bindings", () => {
  it("passes the output of a succeeded predecessor", async () => {
    await start(result(), [
      { id: "src", status: "succeeded", output: "answer" },
    ]);
    expect(valuesOf().answer).toEqual({ type: "text", text: "answer" });
    expect(valuesOf().base).toBe("v");
  });

  it.each([
    ["no output", [{ id: "src", status: "succeeded", output: null }]],
    ["a failed result", [{ id: "src", status: "failed", output: "x" }]],
    ["no result", []],
  ])("passes empty text for %s", async (label, steps) => {
    await start(result(), steps);
    expect(valuesOf().answer).toEqual({ type: "text", text: "" });
  });

  it("passes nothing for bindings the prompt does not name", async () => {
    await start(
      result({
        template: {
          markdown: "plain",
          parameters: [],
          directoryParameter: null,
        },
      }),
    );
    expect(valuesOf()).not.toHaveProperty("answer");
  });

  it("passes nothing for other binding kinds", async () => {
    await start(
      result({
        step: { ...stepOf().step, bindings: { answer: { kind: "source" } } },
      }),
    );
    expect(valuesOf()).not.toHaveProperty("answer");
  });

  it("passes the text of a named port", async () => {
    await start(
      result({
        step: { ...stepOf().step, bindings: { answer: { kind: "port" } } },
      }),
    );
    expect(valuesOf().answer).toEqual({ type: "text", text: "port text" });
  });
});

describe("ticket handoff", () => {
  const receiverOf = (assetInputs: Item[] | undefined): Item =>
    result({
      prepared: {
        ...stepOf().prepared,
        parameters: { values: {}, assetInputs },
      },
    });

  it("accepts predecessors without ticket assets", async () => {
    await start(result(), [], source(undefined));
    await start(
      result(),
      [],
      source([asset("t", []), asset("t", ["a"], "asset")]),
    );
    expect(bindAgentParameters).toHaveBeenCalledTimes(2);
  });

  it("accepts a receiver with the same assets", async () => {
    await start(
      receiverOf([asset("t", ["a"])]),
      [],
      source([asset("t", ["a"])]),
    );
    expect(bindAgentParameters).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no ticket inputs", undefined],
    ["another ticket", [asset("other", ["a"])]],
    ["other assets", [asset("t", ["b"])]],
  ])("refuses a receiver with %s", async (label, assetInputs) => {
    await expect(
      start(receiverOf(assetInputs), [], source([asset("t", ["a"])])),
    ).rejects.toMatchObject({ code: "parameter_asset_transfer_unsupported" });
  });
});
