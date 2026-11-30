import { beforeEach, describe, expect, it, vi } from "vitest";

import { bindAgentParameters } from "./AgentParameterBinding";
import {
  remoteParameterResolvers,
  remoteWorkspaceContext,
  requireRemotePromptSize,
} from "./AgentPlanRemoteParameters";
import {
  requireRemoteResultPayload,
  resolvedRemoteCommand,
} from "./AgentPlanRemoteResolvedCommand";

vi.mock("./AgentParameterBinding", () => ({ bindAgentParameters: vi.fn() }));
vi.mock("./AgentPlanRemoteParameters", () => ({
  remoteParameterResolvers: vi.fn(() => "resolvers"),
  remoteWorkspaceContext: vi.fn(() => "[workspace]"),
  requireRemotePromptSize: vi.fn(),
}));

function loose(value: unknown): never {
  return value as never;
}

describe("requireRemoteResultPayload", () => {
  it("lets non-CLI programs pass", () => {
    expect(() =>
      requireRemoteResultPayload(
        loose({ program: { kind: "script" } }),
        () => false,
      ),
    ).not.toThrow();
  });

  it("requires version 1 and runner support for CLI programs", () => {
    const command = (version: number): never =>
      loose({ program: { kind: "cli" }, resultPayloadVersion: version });
    expect(() =>
      requireRemoteResultPayload(command(1), () => true),
    ).not.toThrow();
    expect(() => requireRemoteResultPayload(command(2), () => true)).toThrow();
    expect(() => requireRemoteResultPayload(command(1), () => false)).toThrow();
  });
});

const run = loose({
  planRevision: 7,
  steps: [
    { id: "done", status: "succeeded", output: "result" },
    { id: "empty", status: "succeeded" },
    { id: "failed", status: "failed", output: "no" },
  ],
});

function remoteOf(
  program: object,
  extra: { step?: object; parameters?: object; recoveryContext?: string } = {},
): never {
  return loose({
    inputs: { plain: "text" },
    command: { revision: 3, workspace: "/w", program },
    step: {
      type: "agent",
      bindings: {
        a: { kind: "result", stepId: "done" },
        b: { kind: "result", stepId: "empty" },
        c: { kind: "result", stepId: "failed" },
        d: { kind: "result", stepId: "missing" },
        e: { kind: "source" },
      },
      configuration: { template: { name: "template" } },
      ...extra.step,
    },
    parameters: extra.parameters,
    recoveryContext: extra.recoveryContext,
  });
}

describe("resolvedRemoteCommand", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(bindAgentParameters).mockResolvedValue(
      loose({
        markdown: "bound",
      }),
    );
  });

  it("refuses API programs", async () => {
    await expect(
      resolvedRemoteCommand(run, remoteOf({ kind: "api" })),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("passes the inputs of a script program as JSON", async () => {
    const command = await resolvedRemoteCommand(
      run,
      remoteOf({ kind: "script" }),
    );
    expect(command).toMatchObject({ revision: 7, sourceRevision: 3 });
    expect(JSON.parse(command.input ?? "")).toEqual({
      plain: "text",
      a: "result",
      b: "",
      c: "",
      d: "",
    });
  });

  it("refuses a program of a step that is no agent or has no configuration", async () => {
    await expect(
      resolvedRemoteCommand(
        run,
        remoteOf({ kind: "cli" }, { step: { type: "script" } }),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    await expect(
      resolvedRemoteCommand(
        run,
        remoteOf({ kind: "cli" }, { step: { configuration: undefined } }),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("binds the prompt without declared parameters", async () => {
    const command = await resolvedRemoteCommand(
      run,
      remoteOf({ kind: "cli", prompt: "p" }, { recoveryContext: "recover " }),
    );
    expect(command.program).toMatchObject({
      prompt: "recover bound[workspace]",
    });
    expect(bindAgentParameters).toHaveBeenCalledWith(
      { name: "template", markdown: "p" },
      expect.objectContaining({ plain: { type: "text", text: "text" } }),
      "resolvers",
    );
    expect(remoteParameterResolvers).toHaveBeenCalledWith(
      expect.objectContaining({ values: {} }),
    );
    expect(requireRemotePromptSize).toHaveBeenCalled();
    expect(remoteWorkspaceContext).toHaveBeenCalledWith(undefined);
  });

  it("only overrides declared text parameters", async () => {
    const parameters = {
      values: { plain: { type: "text", text: "old" }, a: { type: "ticket" } },
    };
    await resolvedRemoteCommand(
      run,
      remoteOf({ kind: "cli", prompt: "p" }, { parameters }),
    );
    const values = vi.mocked(bindAgentParameters).mock.calls[0]?.[1];
    expect(values).toEqual({
      plain: { type: "text", text: "text" },
      a: { type: "ticket" },
    });
  });
});
