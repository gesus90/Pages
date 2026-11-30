import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentAssetError } from "@/backend/error/AgentAssetError";
import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";

import { bindAgentParameters } from "./AgentParameterBinding";
import {
  remoteParameterError,
  remoteParameterResolvers,
  remoteWorkspaceContext,
  requireAssetBudget,
  requireRemotePromptSize,
  validateRemoteParameterPrompt,
} from "./AgentPlanRemoteParameterValidation";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("./AgentParameterBinding", () => ({ bindAgentParameters: vi.fn() }));

function issueOf(error: AgentPlanValidationError): object {
  return (error as unknown as { issues: object[] }).issues[0];
}

function prepared(overrides: object = {}): never {
  return double({
    values: {},
    tickets: { t: { id: "t" } },
    wiki: { w: { id: "w" } },
    workspaces: { x: { path: "/p", workspaceName: "Name" } },
    resources: [{ type: "workspace" }],
    ...overrides,
  });
}

function stepOf(parameters: object[] = [], instruction = ""): never {
  return double({
    id: "step",
    instruction,
    configuration: { template: { markdown: "m {{a}}", parameters } },
  });
}

beforeEach(() => {
  vi.mocked(bindAgentParameters).mockReset();
});

describe("remoteParameterError", () => {
  it.each([
    ["", undefined, "remoteParameter"],
    ["ticket", undefined, "remoteTicketUnavailable"],
    ["wiki", undefined, "remoteWikiUnavailable"],
    ["workspace", undefined, "remoteWorkspaceParameter"],
    ["", "parameter_assets_too_large", "remoteAssetsTooLarge"],
    ["", "parameter_asset_type_unsupported", "remoteAssetType"],
    ["", "parameter_asset_reference_unsupported", "remoteAssetType"],
    ["", "parameter_asset_unavailable", "remoteAssetUnavailable"],
    ["", "parameter_ticket_changed", "remoteAssetUnavailable"],
    ["", "configuration_invalid", "remoteParameter"],
  ])("maps %j and %j to %s", (type, code, reason) => {
    const error = code ? new AgentError(code as never) : new Error("x");
    expect(issueOf(remoteParameterError("n", "p", type, error))).toEqual({
      nodeId: "n",
      port: "p",
      reason,
    });
  });

  it("names an asset failure", () => {
    const error = new AgentAssetError(
      "parameter_asset_unavailable",
      double({ id: "a" }),
      "f.txt",
    );
    expect(issueOf(remoteParameterError("n", "p", "", error))).toMatchObject({
      asset: { id: "a", name: "f.txt" },
    });
  });
});

describe("remoteParameterResolvers", () => {
  const resolvers = remoteParameterResolvers(prepared());

  it("resolves known references", async () => {
    expect(resolvers.allowIncomplete).toBe(true);
    await expect(resolvers.ticket?.("t")).resolves.toEqual({ id: "t" });
    await expect(resolvers.wiki("w")).resolves.toEqual({ id: "w" });
    await expect(resolvers.workspace("x")).resolves.toEqual({ path: "/p" });
  });

  it("rejects unknown references", async () => {
    await expect(resolvers.ticket?.("n")).rejects.toThrow();
    await expect(resolvers.wiki("n")).rejects.toThrow();
    await expect(resolvers.workspace("n")).rejects.toThrow();
  });
});

describe("validateRemoteParameterPrompt", () => {
  it("requires a template", async () => {
    await expect(
      validateRemoteParameterPrompt(double({ id: "s" }), prepared(), "m"),
    ).rejects.toThrow();
  });

  it("accepts a bound prompt", async () => {
    vi.mocked(bindAgentParameters).mockResolvedValue(
      double({ markdown: "ok" }),
    );
    await expect(
      validateRemoteParameterPrompt(stepOf(), prepared(), "m"),
    ).resolves.toBeUndefined();
  });

  it("passes a validation error through", async () => {
    const error = new AgentPlanValidationError([]);
    vi.mocked(bindAgentParameters).mockRejectedValue(error);
    await expect(
      validateRemoteParameterPrompt(stepOf(), prepared(), "m"),
    ).rejects.toBe(error);
  });

  it.each([
    [[{ name: "a", isRequired: true }], {}, "a"],
    [[{ name: "a", isRequired: false }, { name: "b" }], {}, "a"],
    [[], {}, "parameters"],
    [[{ name: "a", isRequired: true }], { a: "set" }, "a"],
  ])(
    "names the port of a binding failure %j",
    async (parameters, values, port) => {
      vi.mocked(bindAgentParameters).mockRejectedValue(new Error("x"));
      const error = await validateRemoteParameterPrompt(
        stepOf(parameters),
        prepared({ values }),
        "m",
      ).catch((caught: unknown) => caught);
      expect(issueOf(error as AgentPlanValidationError)).toMatchObject({
        port,
      });
    },
  );

  it("names the first required parameter that is unset", async () => {
    vi.mocked(bindAgentParameters).mockRejectedValue(new Error("x"));
    const error = await validateRemoteParameterPrompt(
      stepOf([
        { name: "a", isRequired: true },
        { name: "b", isRequired: true },
      ]),
      prepared({ values: { a: "set" } }),
      "m",
    ).catch((caught: unknown) => caught);
    expect(issueOf(error as AgentPlanValidationError)).toMatchObject({
      port: "b",
    });
  });
});

describe("remoteWorkspaceContext", () => {
  it("is empty without workspace resources", () => {
    expect(remoteWorkspaceContext(undefined)).toBe("");
    expect(remoteWorkspaceContext(prepared({ resources: [] }))).toBe("");
  });

  it("lists the pinned workspaces", () => {
    expect(remoteWorkspaceContext(prepared())).toBe(
      "\n\nPages remote workspaces:\nName: /p",
    );
  });
});

describe("requireRemotePromptSize", () => {
  const huge = "x".repeat(100001);

  it("accepts a small prompt", () => {
    expect(() => requireRemotePromptSize(stepOf(), "small")).not.toThrow();
  });

  it("names the contributing parameters", () => {
    const step = stepOf([{ name: "a" }, { name: "z" }]);
    expect(() => requireRemotePromptSize(step, huge)).toThrow(
      AgentPlanValidationError,
    );
    try {
      requireRemotePromptSize(step, huge);
    } catch (error) {
      expect((error as { issues: object[] }).issues).toEqual([
        { nodeId: "step", port: "a", reason: "remotePromptTooLarge" },
      ]);
    }
  });

  it("falls back to the node without a template or parameters", () => {
    for (const step of [
      { id: "step", instruction: "" },
      stepOf([{ name: "z" }]),
    ]) {
      try {
        requireRemotePromptSize(step as never, huge);
      } catch (error) {
        expect((error as { issues: object[] }).issues).toEqual([
          { nodeId: "step", port: null, reason: "remotePromptTooLarge" },
        ]);
      }
    }
  });
});

describe("requireAssetBudget", () => {
  function asset(size: number, modelSize?: number): never {
    return double({
      reference: { id: "r" },
      file: { name: "f", size, modelSize },
    });
  }

  it("accepts assets within the budget", () => {
    expect(() => requireAssetBudget([asset(1), asset(2, 3)])).not.toThrow();
  });

  it("refuses too many files, naming the last", () => {
    const assets = Array.from({ length: 65 }, () => asset(1));
    expect(() => requireAssetBudget(assets)).toThrow(AgentAssetError);
  });

  it("refuses a budget breach without a last asset", () => {
    class UnindexedAssets extends Array<never> {
      /**
       *
       */
      public override at(): undefined {
        return undefined;
      }
    }
    const assets = UnindexedAssets.from(
      Array.from({ length: 65 }, () => asset(1)),
    );
    expect(() => requireAssetBudget(assets)).toThrow(AgentError);
  });

  it("refuses too many bytes", () => {
    expect(() => requireAssetBudget([asset(600 * 1024 * 1024)])).toThrow(
      AgentAssetError,
    );
  });

  it("refuses an oversized manifest", () => {
    expect(() => requireAssetBudget([asset(1, 2 * 1024 * 1024)])).toThrow(
      AgentAssetError,
    );
  });
});
