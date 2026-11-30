import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";

import { remoteAcceptanceContract } from "./AgentPlanRemoteAcceptance";
import {
  remoteModelCommand,
  withRemoteRunnerFeatures,
} from "./AgentPlanRemoteCommand";
import { validateRemoteParameterPrompt } from "./AgentPlanRemoteParameters";
import { prepareRemoteAgentCommand } from "./AgentPlanRemoteAgentPreparation";
import { requireRemoteResultPayload } from "./AgentPlanRemoteResolvedCommand";
import type { Mock } from "vitest";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock("./AgentPlanRemoteCommand", () => ({
  remoteModelCommand: vi.fn(),
  withRemoteRunnerFeatures: vi.fn(),
}));
vi.mock("./AgentPlanRemoteAcceptance", () => ({
  remoteAcceptanceContract: vi.fn(() => "contract"),
}));
vi.mock("./AgentPlanRemoteParameters", () => ({
  validateRemoteParameterPrompt: vi.fn(async () => {}),
}));
vi.mock("./AgentPlanRemoteResolvedCommand", () => ({
  requireRemoteResultPayload: vi.fn(),
}));

const cli = { program: { kind: "cli", prompt: "prompt" }, pagesAccess: 1 };

interface Doubles {
  readonly runners: Record<string, Mock>;
  readonly tasks: Record<string, Mock>;
  readonly options: Parameters<typeof prepareRemoteAgentCommand>[0];
}

function optionsOf(overrides: object = {}): Doubles {
  const runners = {
    supportsAgentAccounts: vi.fn(() => true),
    supportsBrowser: vi.fn(() => false),
    supportsProgress: vi.fn(() => true),
    supportsExactResultPayload: vi.fn(() => true),
  };
  const tasks = {
    checklist: vi.fn(async (userId, projectId, id) => `list-${id}`),
  };
  return {
    runners,
    tasks,
    options: double({
      userId: "user",
      plan: { id: "plan", projectId: "project" },
      step: { id: "step", agentId: "agent", configuration: {} },
      parameters: undefined,
      target: { connectionId: "connection" },
      basis: {},
      validateModel: vi.fn(async () => {}),
      tasks,
      runners,
      canReceiveFiles: vi.fn(() => true),
      ...overrides,
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(remoteModelCommand).mockReturnValue(cli as never);
  vi.mocked(withRemoteRunnerFeatures).mockImplementation((command) => command);
});

describe("prepareRemoteAgentCommand", () => {
  it("builds the command of a plain agent node", async () => {
    const { options, runners } = optionsOf();

    const result = await prepareRemoteAgentCommand(options);

    expect(result).toEqual({ command: cli, acceptanceContract: "contract" });
    expect(withRemoteRunnerFeatures).toHaveBeenCalledWith(cli, {
      accountId: "agent",
      hasAccounts: true,
      hasBrowser: false,
      hasProgress: true,
    });
    const isSupported = vi.mocked(requireRemoteResultPayload).mock
      .calls[0]?.[1];
    expect(isSupported?.()).toBe(true);
    expect(runners.supportsExactResultPayload).toHaveBeenCalledWith(
      "connection",
    );
    expect(validateRemoteParameterPrompt).not.toHaveBeenCalled();
    expect(remoteAcceptanceContract).toHaveBeenCalled();
  });

  it("names the account after the route or the plan step", async () => {
    const routed = optionsOf({
      step: {
        id: "s",
        agentId: "",
        configuration: { runnerRoute: { accountId: "route" } },
      },
    });
    await prepareRemoteAgentCommand(routed.options);
    const anonymous = optionsOf({
      step: { id: "s", agentId: "", configuration: {} },
    });
    await prepareRemoteAgentCommand(anonymous.options);

    const accounts = vi
      .mocked(withRemoteRunnerFeatures)
      .mock.calls.map((call) => call[1].accountId);
    expect(accounts).toEqual(["route", "plan:s"]);
  });

  it("reads the ticket checklists named by the parameters", async () => {
    const { options, tasks } = optionsOf({
      parameters: { tickets: { a: 1, b: 2 }, assets: [], resources: [] },
    });

    await prepareRemoteAgentCommand(options);

    expect(tasks.checklist).toHaveBeenCalledWith("user", "project", "a");
    expect(remoteModelCommand).toHaveBeenCalledWith(expect.anything(), {}, [
      "list-a",
      "list-b",
    ]);
    expect(validateRemoteParameterPrompt).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "prompt",
    );
  });
});

describe("prepareRemoteAgentCommand inputs", () => {
  it("refuses ticket parameters without a task reader", async () => {
    const { options } = optionsOf({
      tasks: undefined,
      parameters: { tickets: { a: 1 }, assets: [], resources: [] },
    });

    await expect(prepareRemoteAgentCommand(options)).rejects.toEqual(
      new AgentError("plan_binding_invalid"),
    );
  });

  it("validates the prompt of a model command", async () => {
    vi.mocked(remoteModelCommand).mockReturnValue(
      double({
        program: { kind: "model", prompt: "model prompt" },
      }),
    );
    const { options } = optionsOf({
      parameters: { assets: [], resources: [] },
    });

    await prepareRemoteAgentCommand(options);

    expect(validateRemoteParameterPrompt).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "model prompt",
    );
  });

  it("does not validate a prompt of a script command", async () => {
    vi.mocked(remoteModelCommand).mockReturnValue(
      double({
        program: { kind: "script" },
      }),
    );
    const { options } = optionsOf({
      parameters: { assets: [], resources: [] },
    });

    await prepareRemoteAgentCommand(options);

    expect(validateRemoteParameterPrompt).not.toHaveBeenCalled();
  });

  it("refuses assets the runner cannot receive", async () => {
    const { options } = optionsOf({
      parameters: { assets: [{}], resources: [] },
      canReceiveFiles: vi.fn(() => false),
    });

    await expect(prepareRemoteAgentCommand(options)).rejects.toEqual(
      new AgentPlanValidationError([
        { nodeId: "step", port: null, reason: "remoteAssetRunner" },
      ]),
    );
  });

  it("accepts assets the runner can receive", async () => {
    const { options } = optionsOf({
      parameters: { assets: [{}], resources: [] },
    });

    await expect(prepareRemoteAgentCommand(options)).resolves.toBeDefined();
  });

  it("refuses resources without Pages access", async () => {
    vi.mocked(remoteModelCommand).mockReturnValue(
      double({
        program: { kind: "cli", prompt: "p" },
      }),
    );
    const { options } = optionsOf({
      parameters: { assets: [], resources: [{}] },
    });

    await expect(prepareRemoteAgentCommand(options)).rejects.toEqual(
      new AgentError("plan_mcp_unavailable"),
    );
  });
});
