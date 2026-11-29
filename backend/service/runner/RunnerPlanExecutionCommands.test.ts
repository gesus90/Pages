import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { LOCAL_RUNNER_CONNECTION_ID } from "./LocalRunnerIdentity";
import { RunnerPlanExecution } from "./RunnerPlanExecution";

import type * as RunnerExecution from "@/definition/RunnerExecution";
import type { RunnerJobResult } from "@/definition/RunnerProtocol";

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  sessions: [] as unknown[][],
  request: vi.fn(),
}));

vi.mock("./RunnerManagedJobs", () => ({
  RunnerManagedJobs: class {
    public run = mocks.run;
  },
}));
vi.mock("./RunnerPlanSession", () => ({
  RunnerPlanSession: class {
    public constructor(...args: unknown[]) {
      mocks.sessions.push(args);
    }
  },
}));
vi.mock("@/backend/agents/TicketAssetInput", () => ({
  readTicketAssetInput: async () => [],
}));
vi.mock("@/backend/agents/providers/TextProviderPayload", () => ({
  createTextProviderRequest: mocks.request,
}));
vi.mock("@/backend/service/agents/AgentPlanSnapshot", () => ({
  readPlanSnapshot: (snapshot: unknown) => snapshot,
}));
vi.mock("@/definition/RunnerExecution", async (importOriginal) => ({
  ...(await importOriginal<typeof RunnerExecution>()),
  runnerExecutionSchema: { parse: (command: unknown) => command },
}));

type Plain = Record<string, unknown>;
type Input = Parameters<RunnerPlanExecution["run"]>[0];

const USER = "user-1";
const CONNECTION = "conn-1";
const SIGNAL = new AbortController().signal;
const OK: RunnerJobResult = {
  output: "answer",
  closeout: "confirmed",
  exitCode: 0,
};
const CODEX_TOOLS = [{ tool: "codex", catalogRevision: "r1" }];

function cast<T>(value: unknown): T {
  return value as T;
}

interface Deps {
  readonly runners: { catalog: ReturnType<typeof vi.fn> };
  readonly cipher: { encrypt: ReturnType<typeof vi.fn> };
  readonly runs: { snapshot: ReturnType<typeof vi.fn> };
  readonly saveBody: ReturnType<typeof vi.fn>;
}

function createExecution(): {
  readonly execution: RunnerPlanExecution;
  readonly deps: Deps;
} {
  const deps = {
    access: {
      requireUser: vi.fn(async () => undefined),
      requireClaudeBudget: vi.fn(async () => undefined),
    },
    runners: {
      ready: vi.fn(async () => []),
      catalog: vi.fn(async () => ({
        tools: [{ tool: "claude", catalogRevision: "all" }],
        accounts: [
          { id: CONNECTION, tools: CODEX_TOOLS },
          { id: "x", tools: [] },
        ],
      })),
    },
    runs: {
      find: vi.fn(async () => ({
        id: "run-1",
        planId: "plan-1",
        userId: USER,
        planRevision: 4,
        steps: [{ id: "s1" }],
      })),
      snapshot: vi.fn(),
    },
    cipher: { encrypt: vi.fn(() => "sealed") },
    bridgeUrl: "http://bridge",
    saveBody: vi.fn(async () => "body-file"),
    finishLegacy: vi.fn(),
  };
  return {
    execution: new RunnerPlanExecution(
      cast<ConstructorParameters<typeof RunnerPlanExecution>[0]>(deps),
    ),
    deps,
  };
}

function makeInput(over: Plain = {}, provider = "openai"): Plain {
  return {
    userId: USER,
    prompt: "prompt",
    directory: "/work",
    agent: {
      model: "model",
      reasoningEffort: "high",
      connection: { id: CONNECTION, provider },
    },
    resourceContext: { runId: "run-1", stepId: "s1" },
    ...over,
  };
}

async function runInput(
  execution: RunnerPlanExecution,
  over: Plain = {},
  provider = "openai",
): Promise<Plain> {
  await execution.run(cast<Input>(makeInput(over, provider)), SIGNAL);
  return lastCommand();
}

function lastCommand(): Plain {
  return cast<{ command: Plain }>(mocks.run.mock.lastCall?.[0]).command;
}

async function sessionTurn(
  execution: RunnerPlanExecution,
  provider: string,
  session: Plain = {},
  control: Plain = {},
): Promise<Plain> {
  const input = makeInput(
    { options: { access: "read_only" }, ...session },
    provider,
  );
  await execution.open(cast(input), SIGNAL, cast({}));
  const context = cast<{
    execute: (next: unknown, control: unknown) => Promise<unknown>;
  }>(mocks.sessions.at(-1)?.[2]);
  await context.execute(input, { signal: SIGNAL, ...control });
  return lastCommand();
}

function program(command: Plain): Plain {
  return cast<Plain>(command.program);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessions.length = 0;
  mocks.run.mockResolvedValue(OK);
  mocks.request.mockReturnValue({ path: "/v1", body: { q: 1 } });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("RunnerPlanExecution API commands", () => {
  it("sends a small request inline", async () => {
    const { execution } = createExecution();

    const command = await runInput(execution, { webSearch: true });

    expect(command).toMatchObject({
      version: 1,
      revision: 4,
      workspace: "/work",
      timeoutSeconds: 0,
      outputBytes: 1048576,
      pagesAccess: 1,
      managed: { connectionId: CONNECTION },
    });
    expect(program(command)).toEqual({
      kind: "api",
      provider: "openai",
      connectionId: CONNECTION,
      model: "model",
      path: "/v1",
      body: { q: 1 },
      webSearch: true,
    });
  });

  it("stores a large request body as a file", async () => {
    const { execution, deps } = createExecution();
    mocks.request.mockReturnValue({
      path: "/v1",
      body: { q: "x".repeat(200001) },
    });

    const command = await runInput(execution);

    expect(program(command)).toMatchObject({ bodyFile: "body-file" });
    expect(program(command)).not.toHaveProperty("body");
    expect(deps.saveBody).toHaveBeenCalledWith("plan-1", expect.any(String));
  });

  it("takes the working directory from the input or the root", async () => {
    const { execution } = createExecution();

    expect((await runInput(execution, { directory: null })).workspace).toBe(
      "/",
    );
  });
});

describe("RunnerPlanExecution frozen commands", () => {
  const frozen = (over: Plain = {}): Plain => ({
    timeoutSeconds: 9,
    program: { kind: "cli", prompt: "frozen", route: {} },
    ...over,
  });

  it("replaces the prompt of a frozen program and keeps its account", async () => {
    const { execution } = createExecution();
    const runnerCommand = frozen({
      agentAccount: { version: 1, id: "frozen-account" },
    });

    const command = await runInput(execution, { runnerCommand }, "codex_cli");

    expect(command).toMatchObject({
      timeoutSeconds: 9,
      outputBytes: 65536,
      agentAccount: { version: 1, id: "frozen-account" },
      continuation: { version: 1 },
      resultPayloadVersion: 1,
      progressVersion: 1,
    });
    expect(program(command)).toMatchObject({ kind: "cli", prompt: "prompt" });
  });

  it("keeps programs without a prompt unchanged", async () => {
    const { execution } = createExecution();
    const runnerCommand = frozen({ program: { kind: "api", path: "/p" } });

    const command = await runInput(execution, { runnerCommand });

    expect(program(command)).toEqual({ kind: "api", path: "/p" });
  });

  it("adds the account of the connection unless a remote target or bound antigravity owns it", async () => {
    const { execution } = createExecution();
    const runnerCommand = frozen();

    const local = await runInput(execution, { runnerCommand }, "codex_cli");
    expect(local.agentAccount).toEqual({ version: 1, id: CONNECTION });
    const remote = await runInput(
      execution,
      { runnerCommand, runnerTarget: { connectionId: "remote" } },
      "codex_cli",
    );
    expect(remote).not.toHaveProperty("agentAccount");
    expect(cast<Plain>(remote.managed).connectionId).toBeUndefined();
    vi.stubEnv("PAGES_ANTIGRAVITY_CONNECTION_ID", CONNECTION);
    const bound = await runInput(execution, { runnerCommand }, "antigravity");
    expect(bound).not.toHaveProperty("agentAccount");
    const other = await runInput(execution, { runnerCommand }, "claude_code");
    expect(other.agentAccount).toBeDefined();
  });

  it("moves oversized prompts into a stored file", async () => {
    const { execution, deps } = createExecution();
    const runnerCommand = frozen();

    for (const prompt of ["x".repeat(100001), "€".repeat(70000)]) {
      deps.saveBody.mockClear();
      const command = await runInput(
        execution,
        { runnerCommand, prompt },
        "codex_cli",
      );
      expect(program(command).prompt).toBe("");
      expect(cast<Plain>(command.managed).promptFile).toBe("body-file");
      expect(deps.saveBody).toHaveBeenCalledWith("plan-1", prompt);
    }
    const normal = await runInput(execution, { runnerCommand }, "codex_cli");
    expect(program(normal).prompt).toBe("prompt");
  });
});

describe("RunnerPlanExecution timeouts and recording", () => {
  it("prefers the frozen, runner, session and agent timeouts in that order", async () => {
    const { execution } = createExecution();
    const agent = {
      model: "model",
      reasoningEffort: null,
      connection: { id: CONNECTION, provider: "openai" },
      run: { timeoutMinutes: 2 },
    };

    expect((await runInput(execution, { agent })).timeoutSeconds).toBe(120);
    expect(
      (await runInput(execution, { agent, runnerTimeoutSeconds: 7 }))
        .timeoutSeconds,
    ).toBe(7);
    const frozen = { timeoutSeconds: 3, program: { kind: "api" } };
    expect(
      (
        await runInput(execution, {
          agent,
          runnerTimeoutSeconds: 7,
          runnerCommand: frozen,
        })
      ).timeoutSeconds,
    ).toBe(3);
    const session = await sessionTurn(execution, "openrouter", {
      options: { access: "read_only", timeoutMinutes: 5 },
    });
    expect(session.timeoutSeconds).toBe(300);
  });

  it("binds the recording identity and the request attempt", async () => {
    const { execution } = createExecution();
    const recording = {
      key: { attemptId: "recorded", planId: "rec-plan" },
      instanceId: "inst",
      agentId: "agent",
      connectionId: "rec-conn",
      requestedModel: "requested",
    };

    await runInput(execution, { recording });
    const binding = cast<{ binding: Plain }>(
      mocks.run.mock.lastCall?.[0],
    ).binding;

    expect(binding).toMatchObject({
      recordingAttemptId: "recorded",
      recordingInstanceId: "inst",
      recordingAgentId: "agent",
      recordingConnectionId: "rec-conn",
      recordingModel: "requested",
    });
    await execution.run(
      cast<Input>(makeInput({ recording: { key: {} } })),
      SIGNAL,
      {
        attemptId: "claim",
        dispatched: vi.fn(),
      },
    );
    const claimed = cast<{ binding: Plain }>(
      mocks.run.mock.lastCall?.[0],
    ).binding;
    expect(claimed).toMatchObject({
      attemptId: "claim",
      recordingAttemptId: "claim",
      recordingModel: "model",
    });
  });
});

describe("RunnerPlanExecution CLI sessions", () => {
  it("routes an account session through its catalog entry", async () => {
    const { execution } = createExecution();
    const session = {
      purpose: "decision",
      runnerWorkspaceId: "workspace-1",
      mcp: { token: "bridge-token" },
      options: { access: "yolo", browser: true },
    };

    const command = await sessionTurn(execution, "codex_cli", session, {
      resume: "native",
    });

    expect(program(command)).toEqual({
      kind: "cli",
      route: {
        connectionId: LOCAL_RUNNER_CONNECTION_ID,
        workspaceId: "workspace-1",
        accountId: CONNECTION,
        tool: "codex",
        catalogRevision: "r1",
      },
      model: "model",
      linkedProvider: undefined,
      purpose: "decision",
      reasoningEffort: "high",
      access: "yolo",
      prompt: "prompt",
    });
    expect(command).toMatchObject({
      browser: 1,
      continuation: { version: 1, resumeSessionId: "native" },
      managed: { bridge: "sealed" },
    });
  });

  it("falls back to the recording plan and the run plan for the workspace", async () => {
    const { execution } = createExecution();
    const recording = { key: { planId: "rec-plan", attemptId: "a" } };

    const recorded = await sessionTurn(execution, "codex_cli", { recording });
    const plain = await sessionTurn(execution, "codex_cli");

    expect(cast<Plain>(program(recorded).route).workspaceId).toBe("rec-plan");
    expect(cast<Plain>(program(plain).route).workspaceId).toBe("plan-1");
    expect(plain).not.toHaveProperty("browser");
    expect(cast<Plain>(plain.managed)).not.toHaveProperty("bridge");
  });

  it("uses the whole catalog for a full environment and a bound antigravity", async () => {
    const { execution, deps } = createExecution();
    deps.runners.catalog.mockResolvedValue({
      tools: [
        { tool: "claude", catalogRevision: "all" },
        { tool: "antigravity", catalogRevision: "ag" },
      ],
    });

    const full = await sessionTurn(execution, "claude_code", {
      options: { access: "full_environment" },
    });
    expect(cast<Plain>(program(full).route).catalogRevision).toBe("all");
    vi.stubEnv("PAGES_ANTIGRAVITY_CONNECTION_ID", CONNECTION);
    const bound = await sessionTurn(execution, "antigravity");
    expect(program(bound).route).toMatchObject({
      tool: "antigravity",
      accountId: undefined,
      catalogRevision: "ag",
    });
    expect(bound).not.toHaveProperty("agentAccount");
  });

  it("links OpenRouter models through OpenCode without a catalog entry", async () => {
    const { execution, deps } = createExecution();
    deps.runners.catalog.mockResolvedValue(null);

    const command = await sessionTurn(execution, "openrouter");

    expect(program(command)).toMatchObject({
      model: "openrouter/model",
      linkedProvider: "openrouter",
      route: { tool: "opencode", catalogRevision: "managed-provider" },
    });
  });
});

describe("RunnerPlanExecution CLI session refusals", () => {
  it("refuses a model the catalog does not offer", async () => {
    const { execution, deps } = createExecution();
    const unavailable = new AgentError("plan_model_unavailable");

    await expect(sessionTurn(execution, "openai")).rejects.toThrow(unavailable);
    await expect(sessionTurn(execution, "claude_code")).rejects.toThrow(
      unavailable,
    );
    deps.runners.catalog.mockResolvedValue(null);
    await expect(sessionTurn(execution, "codex_cli")).rejects.toThrow(
      unavailable,
    );
    deps.runners.catalog.mockResolvedValue({
      accounts: [{ id: CONNECTION, tools: [{ tool: "codex" }] }],
    });
    await expect(sessionTurn(execution, "codex_cli")).rejects.toThrow(
      unavailable,
    );
  });

  it("refuses an unknown access mode", async () => {
    const { execution } = createExecution();

    await expect(
      sessionTurn(execution, "codex_cli", { options: { access: "other" } }),
    ).rejects.toThrow(new AgentError("plan_context_changed"));
    await expect(
      sessionTurn(execution, "codex_cli", { options: {} }),
    ).rejects.toThrow(new AgentError("plan_context_changed"));
  });
});

describe("RunnerPlanExecution file basis", () => {
  const snapshot = {
    plan: { id: "plan-1" },
    steps: [
      {
        step: { id: "s1" },
        prepared: { parameters: { assetInputs: "old", keep: 1 } },
      },
      {
        step: { id: "s2" },
        prepared: { parameters: { assetInputs: "other" } },
      },
    ],
    remoteSteps: [
      { step: { id: "s1" }, parameters: "old-parameters" },
      { step: { id: "s2" }, parameters: "other-parameters" },
    ],
  };

  async function basis(over: Plain, stored: Plain = snapshot): Promise<Plain> {
    const { execution, deps } = createExecution();
    deps.runs.snapshot.mockResolvedValue(stored);
    const command = await runInput(execution, over);
    const saved = deps.saveBody.mock.calls.find((call) => call[0] === "plan-1");
    expect(cast<Plain>(command.managed).files).toBe("body-file");
    return cast<Plain>(JSON.parse(String(saved?.[1])));
  }

  it("pins new ticket inputs to the running step only", async () => {
    const saved = await basis({ ticketInputs: [{ id: "t" }] });

    expect(cast<Plain[]>(saved.steps)).toMatchObject([
      { prepared: { parameters: { assetInputs: [{ id: "t" }], keep: 1 } } },
      { prepared: { parameters: { assetInputs: "other" } } },
    ]);
    expect(cast<Plain[]>(saved.remoteSteps)[0]?.parameters).toBe(
      "old-parameters",
    );
  });

  it("pins new runner parameters and keeps earlier ticket inputs", async () => {
    const saved = await basis({ runnerParameters: "new-parameters" });

    expect(cast<Plain[]>(saved.steps)[0]).toMatchObject({
      prepared: { parameters: { assetInputs: "old" } },
    });
    expect(cast<Plain[]>(saved.remoteSteps)).toMatchObject([
      { parameters: "new-parameters" },
      { parameters: "other-parameters" },
    ]);
  });

  it("tolerates a snapshot without remote steps and skips runs without file inputs", async () => {
    const saved = await basis(
      { ticketInputs: [{ id: "t" }] },
      {
        ...snapshot,
        remoteSteps: undefined,
      },
    );
    expect(saved).not.toHaveProperty("remoteSteps");
    const { execution, deps } = createExecution();
    const command = await runInput(execution, { ticketInputs: [] });
    expect(cast<Plain>(command.managed).files).toBeUndefined();
    expect(deps.runs.snapshot).not.toHaveBeenCalled();
  });
});
