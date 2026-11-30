import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { agentRunOptionsFor } from "@/definition/AgentConfiguration";
import { planScriptIssues } from "@/definition/AgentPlanScript";

import { planBindings } from "./AgentPlanBindings";
import { buildPlanContract, renderPlanAssignment } from "./AgentPlanContract";
import {
  remoteModelCommand,
  remotePlanContract,
  remoteScriptCommand,
  remoteTextInputs,
  withRemoteRunnerFeatures,
} from "./AgentPlanRemoteCommand";

import type { AgentPlanStep } from "@/definition/AgentPlan";
import type * as ScriptModule from "@/definition/AgentPlanScript";
import type { AgentPlanScript } from "@/definition/AgentPlanScript";
import type { RunnerExecution } from "@/definition/RunnerExecution";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock("@/definition/AgentConfiguration", () => ({
  agentRunOptionsFor: vi.fn(),
}));
vi.mock("@/definition/AgentPlanScript", async (importOriginal) => ({
  ...(await importOriginal<typeof ScriptModule>()),
  planScriptIssues: vi.fn(() => []),
}));
vi.mock("./AgentPlanBindings", () => ({ planBindings: vi.fn(() => ({})) }));
vi.mock("./AgentPlanContract", () => ({
  buildPlanContract: vi.fn(() => "contract"),
  renderPlanAssignment: vi.fn(() => "assignment"),
}));

const context = new AgentError("plan_context_changed");
const basis = double({ workspace: "dir", pagesAccess: 1 });

function stepOf(overrides: object = {}): AgentPlanStep {
  return {
    id: "step",
    type: "agent",
    instruction: "Do it",
    completion: "report",
    completionGate: "none",
    bindings: {},
    configuration: {
      model: "model",
      reasoningEffort: "high",
      runnerRoute: { tool: "codex" },
      template: { markdown: "Template", run: {}, parameters: [] },
    },
    ...overrides,
  } as unknown as AgentPlanStep;
}

function withConfiguration(configuration: object): AgentPlanStep {
  return stepOf({ configuration });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(agentRunOptionsFor).mockReturnValue(
    double({
      access: "read_only",
      timeoutMinutes: 7,
    }),
  );
  vi.mocked(planScriptIssues).mockReturnValue([]);
});

describe("remotePlanContract", () => {
  it("builds the contract of a runner tool", () => {
    expect(remotePlanContract(stepOf(), [])).toBe("contract");
    expect(buildPlanContract).toHaveBeenCalledWith("Do it", [], {
      isReadOnly: true,
      completion: "report",
      completionGate: "none",
    });
  });

  it("refuses a step without configuration or tool", () => {
    expect(() =>
      remotePlanContract(stepOf({ configuration: undefined }), []),
    ).toThrow(context);
    expect(() =>
      remotePlanContract(withConfiguration({ runnerRoute: {} }), []),
    ).toThrow(context);
    expect(() => remotePlanContract(withConfiguration({}), [])).toThrow(
      context,
    );
  });
});

describe("remoteTextInputs", () => {
  const plan = double({});
  const text = (name: string, defaultValue: unknown = null): object => ({
    name,
    type: "text",
    defaultValue,
  });

  it("resolves bound, default and missing text values", () => {
    vi.mocked(planBindings).mockReturnValue(
      double({
        bound: { type: "text", text: "value" },
        other: { type: "number" },
      }),
    );
    const step: AgentPlanStep = stepOf({
      bindings: { fromResult: double({ kind: "result" }) },
      configuration: {
        template: {
          parameters: [
            text("bound"),
            text("other"),
            text("fallback", { type: "text", text: "default" }),
            text("fromResult"),
            text("empty"),
          ],
        },
      },
    });

    expect(remoteTextInputs(plan, step, [])).toEqual({
      bound: "value",
      other: "",
      fallback: "default",
      empty: "",
    });
  });

  it("reads the inputs of a script", () => {
    const script = {
      type: "script",
      bindings: {},
      inputs: [{ name: "name", isRequired: true }],
    } as unknown as AgentPlanScript;

    expect(remoteTextInputs(plan, script, [])).toEqual({ name: "" });
  });

  it("refuses missing or non-text parameters", () => {
    const binding = new AgentError("plan_binding_invalid");

    expect(() =>
      remoteTextInputs(plan, stepOf({ configuration: undefined }), []),
    ).toThrow(binding);
    expect(() =>
      remoteTextInputs(
        plan,
        withConfiguration({
          template: { parameters: [{ name: "a", type: "ticket" }] },
        }),
        [],
      ),
    ).toThrow(binding);
  });
});

describe("remoteScriptCommand", () => {
  const target = double({ workspaceId: "ws" });
  const interpreters = [{ id: "sh" }, { id: "py" }] as never;
  const script = (overrides: object = {}): AgentPlanScript =>
    ({
      interpreterProfileId: "ws-py",
      outputs: [{}],
      timeoutSeconds: 30,
      content: "print()",
      ...overrides,
    }) as unknown as AgentPlanScript;

  it("selects the interpreter of this runner", () => {
    expect(
      remoteScriptCommand(script(), target, interpreters, basis),
    ).toMatchObject({
      hasOutput: true,
      timeoutSeconds: 30,
      program: { kind: "script", interpreter: { id: "py" }, source: "print()" },
    });
    expect(
      remoteScriptCommand(script({ outputs: [] }), target, interpreters, basis)
        .hasOutput,
    ).toBe(false);
  });

  it("refuses an unknown interpreter or an invalid script", () => {
    const unavailable = new AgentError("plan_script_interpreter_unavailable");

    expect(() =>
      remoteScriptCommand(
        script({ interpreterProfileId: "x" }),
        target,
        interpreters,
        basis,
      ),
    ).toThrow(unavailable);
    vi.mocked(planScriptIssues).mockReturnValue(["name"]);
    expect(() =>
      remoteScriptCommand(script(), target, interpreters, basis),
    ).toThrow(unavailable);
  });
});

describe("remoteModelCommand tool routes", () => {
  it("builds a read-only CLI command", () => {
    const command = remoteModelCommand(stepOf(), basis);

    expect(command).toMatchObject({
      resultPayloadVersion: 1,
      timeoutSeconds: 420,
      program: {
        kind: "cli",
        model: "model",
        reasoningEffort: "high",
        access: "read_only",
        prompt: "Template\n\nDo it\n\nassignment",
      },
    });
    expect(command).not.toHaveProperty("browser");
    expect(renderPlanAssignment).toHaveBeenCalledWith(
      expect.objectContaining({
        isReadOnly: true,
        usesMcp: true,
        runnerLabel: "codex",
      }),
    );
  });

  it("adds the browser and tells when Pages access is off", () => {
    vi.mocked(agentRunOptionsFor).mockReturnValue(
      double({
        access: "yolo",
        timeoutMinutes: 1,
        browser: 1,
      }),
    );

    const command = remoteModelCommand(stepOf(), double({ workspace: "dir" }));

    expect(command).toMatchObject({ browser: 1 });
    expect(renderPlanAssignment).toHaveBeenCalledWith(
      expect.objectContaining({ isReadOnly: false, usesMcp: false }),
    );
  });

  it("refuses write access and a missing route", () => {
    vi.mocked(agentRunOptionsFor).mockReturnValue(
      double({ access: "workspace_write" }),
    );

    expect(() => remoteModelCommand(stepOf(), basis)).toThrow(context);
    expect(() => remoteModelCommand(withConfiguration({}), basis)).toThrow(
      context,
    );
    expect(() =>
      remoteModelCommand(stepOf({ configuration: undefined }), basis),
    ).toThrow(context);
  });
});

describe("remoteModelCommand model routes", () => {
  const route = { provider: "api" };
  const modelStep = (
    run: object | undefined,
    completion = "report",
  ): AgentPlanStep =>
    stepOf({
      completion,
      configuration: {
        model: "m",
        runnerRoute: route,
        template: { markdown: "T", run },
      },
    });

  it("builds a model request with its deadline", () => {
    expect(
      remoteModelCommand(modelStep({ timeoutMinutes: 3 }), basis),
    ).toMatchObject({
      timeoutSeconds: 180,
      program: { kind: "model", route, model: "m", prompt: "T\n\nDo it" },
    });
    expect(remoteModelCommand(modelStep({}), basis).timeoutSeconds).toBe(300);
    expect(remoteModelCommand(modelStep(undefined), basis).timeoutSeconds).toBe(
      300,
    );
    expect(
      remoteModelCommand(modelStep({ timeoutMinutes: 0 }), basis)
        .timeoutSeconds,
    ).toBe(60);
  });

  it("refuses a model request that has todos to report", () => {
    expect(() => remoteModelCommand(modelStep({}, "todos"), basis)).toThrow(
      context,
    );
  });
});

describe("withRemoteRunnerFeatures", () => {
  const features = {
    accountId: "account",
    hasAccounts: true,
    hasBrowser: true,
    hasProgress: true,
  };
  const cli = (extra: object = {}): RunnerExecution =>
    ({ program: { kind: "cli" }, ...extra }) as unknown as RunnerExecution;

  it("keeps commands that are no CLI", () => {
    const command = {
      program: { kind: "model" },
    } as unknown as RunnerExecution;

    expect(withRemoteRunnerFeatures(command, features)).toBe(command);
  });

  it("adds the announced contracts", () => {
    expect(
      withRemoteRunnerFeatures(cli({ browser: 1 }), features),
    ).toMatchObject({
      agentAccount: { version: 1, id: "account" },
      progressVersion: 1,
    });
    const plain = withRemoteRunnerFeatures(cli(), {
      ...features,
      hasAccounts: false,
      hasProgress: false,
    });
    expect(plain).not.toHaveProperty("agentAccount");
    expect(plain).not.toHaveProperty("progressVersion");
  });

  it("refuses a browser the runner does not offer", () => {
    expect(() =>
      withRemoteRunnerFeatures(cli({ browser: 1 }), {
        ...features,
        hasBrowser: false,
      }),
    ).toThrow(context);
  });
});
