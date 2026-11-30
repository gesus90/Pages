import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  readAgentConfiguration,
  readAgentTargets,
} from "@/backend/agents/AgentConfigurationInput";
import { agentParameterIssues } from "@/definition/AgentParameters";
import { isAgentRunOptionsAllowed } from "@/definition/AgentConfiguration";

import {
  readAgentProfileInput,
  requireAllowedRunOptions,
} from "./AgentProfileValidation";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("@/backend/agents/AgentConfigurationInput", () => ({
  readAgentConfiguration: vi.fn(),
  readAgentTargets: vi.fn(),
}));
vi.mock("@/definition/AgentParameters", () => ({
  agentParameterIssues: vi.fn(),
}));
vi.mock("@/definition/AgentConfiguration", () => ({
  isAgentRunOptionsAllowed: vi.fn(),
}));

function valid(overrides: object = {}): Record<string, unknown> {
  return {
    name: " Name ",
    connectionId: "conn",
    model: "model",
    reasoningEffort: null,
    isActive: true,
    purposes: ["chat", "chat"],
    targets: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readAgentTargets).mockReturnValue([]);
  vi.mocked(agentParameterIssues).mockReturnValue([]);
});

describe("readAgentProfileInput", () => {
  it("reads a minimal profile with unique purposes", () => {
    expect(readAgentProfileInput(valid())).toEqual({
      name: "Name",
      connectionId: "conn",
      model: "model",
      reasoningEffort: null,
      isActive: true,
      purposes: ["chat"],
      targets: [],
    });
  });

  it("reads effort, revision and configuration", () => {
    const configuration = {
      scope: "system",
      accessMode: "shared",
      parameters: [],
    };
    vi.mocked(readAgentConfiguration).mockReturnValue(configuration as never);
    expect(
      readAgentProfileInput(
        valid({ reasoningEffort: "high", revision: 2, configuration: {} }),
      ),
    ).toMatchObject({ reasoningEffort: "high", revision: 2, configuration });
  });

  it("rejects invalid fields", () => {
    expect(() => readAgentProfileInput(null)).toThrow();
    expect(() => readAgentProfileInput(valid({ isActive: "yes" }))).toThrow();
    expect(() => readAgentProfileInput(valid({ name: " " }))).toThrow();
    expect(() => readAgentProfileInput(valid({ name: 1 }))).toThrow();
    expect(() =>
      readAgentProfileInput(valid({ name: "x".repeat(81) })),
    ).toThrow();
    expect(() =>
      readAgentProfileInput(valid({ name: "key sk-abcdefghijklmnop1234" })),
    ).toThrow();
    expect(() => readAgentProfileInput(valid({ purposes: [] }))).toThrow();
    expect(() => readAgentProfileInput(valid({ purposes: "chat" }))).toThrow();
    expect(() =>
      readAgentProfileInput(valid({ purposes: ["chat", "agent", "chat"] })),
    ).toThrow();
    expect(() => readAgentProfileInput(valid({ purposes: ["x"] }))).toThrow();
    expect(() => readAgentProfileInput(valid({ revision: 0 }))).toThrow();
    expect(() => readAgentProfileInput(valid({ revision: "1" }))).toThrow();
    expect(() => readAgentProfileInput(valid({ revision: 1.5 }))).toThrow();
  });
});

describe("readAgentProfileInput targets", () => {
  it("rejects mixed target kinds and system targets without purpose", () => {
    vi.mocked(readAgentTargets).mockReturnValue(
      stubOf([
        { kind: "system", targetId: "chat" },
        { kind: "user", targetId: "u" },
      ]),
    );
    expect(() => readAgentProfileInput(valid())).toThrow();
    vi.mocked(readAgentTargets).mockReturnValue(
      stubOf([{ kind: "system", targetId: "agent" }]),
    );
    expect(() => readAgentProfileInput(valid())).toThrow();
    vi.mocked(readAgentTargets).mockReturnValue(
      stubOf([{ kind: "system", targetId: "chat" }]),
    );
    expect(readAgentProfileInput(valid()).targets).toHaveLength(1);
  });

  it("validates the configuration against targets and activity", () => {
    const person = {
      scope: "person",
      accessMode: "personal",
      parameters: [],
    };
    vi.mocked(readAgentConfiguration).mockReturnValue(person as never);
    vi.mocked(readAgentTargets).mockReturnValue(
      stubOf([{ kind: "person", targetId: "u" }]),
    );
    expect(readAgentProfileInput(valid({ configuration: {} }))).toBeDefined();
    vi.mocked(readAgentTargets).mockReturnValue(
      stubOf([{ kind: "group", targetId: "g" }]),
    );
    expect(() => readAgentProfileInput(valid({ configuration: {} }))).toThrow();
    vi.mocked(readAgentConfiguration).mockReturnValue(
      stubOf({
        ...person,
        accessMode: "shared",
      }),
    );
    vi.mocked(readAgentTargets).mockReturnValue(
      stubOf([{ kind: "person", targetId: "u" }]),
    );
    expect(() => readAgentProfileInput(valid({ configuration: {} }))).toThrow();
    vi.mocked(readAgentConfiguration).mockReturnValue(
      stubOf({
        scope: "group",
        accessMode: "shared",
        parameters: [],
      }),
    );
    vi.mocked(readAgentTargets).mockReturnValue([]);
    expect(() => readAgentProfileInput(valid({ configuration: {} }))).toThrow();
    expect(
      readAgentProfileInput(valid({ configuration: {}, isActive: false })),
    ).toBeDefined();
  });

  it("refuses parameter issues only for active profiles", () => {
    vi.mocked(readAgentConfiguration).mockReturnValue(
      stubOf({
        scope: "system",
        accessMode: "shared",
        parameters: [],
      }),
    );
    vi.mocked(agentParameterIssues).mockReturnValue(stubOf(["issue"]));
    expect(() => readAgentProfileInput(valid({ configuration: {} }))).toThrow();
    expect(
      readAgentProfileInput(valid({ configuration: {}, isActive: false })),
    ).toBeDefined();
  });
});

describe("requireAllowedRunOptions", () => {
  it("accepts allowed options", () => {
    vi.mocked(isAgentRunOptionsAllowed).mockReturnValue(true);
    expect(() =>
      requireAllowedRunOptions("codex_cli", undefined, undefined),
    ).not.toThrow();
  });

  it("names the refusal by provider", () => {
    vi.mocked(isAgentRunOptionsAllowed).mockReturnValue(false);
    const code = (provider: string): unknown => {
      try {
        requireAllowedRunOptions(provider as never, undefined, undefined);
      } catch (error: unknown) {
        return (error as { code: string }).code;
      }
      return null;
    };
    expect(code("codex_cli")).toBe("codex_permission_mode_required");
    expect(code("claude_code")).toBe("claude_permission_mode_required");
    expect(code("opencode")).toBe("opencode_permission_mode_required");
    expect(code("openrouter")).toBe("opencode_permission_mode_required");
    expect(code("other")).toBe("plan_run_option_unsupported");
  });
});
