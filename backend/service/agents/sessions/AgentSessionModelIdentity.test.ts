import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { describeSessionIdentity } from "./AgentSessionModelIdentity";

import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type {
  AgentSessionModelReport,
  AgentSessionReportedValue,
} from "@/definition/AgentSessionJournal";
import type { AgentCatalogModelName } from "@/definition/AgentModelIdentity";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const NOTHING: AgentSessionReportedValue = {
  value: null,
  source: null,
  reportedAt: null,
};

function reported(
  value: string | null,
  source: AgentSessionReportedValue["source"],
): AgentSessionReportedValue {
  return { value, source, reportedAt: null };
}

function reportOf(
  overrides: Partial<AgentSessionModelReport> = {},
): AgentSessionModelReport {
  return {
    requestedModel: NOTHING,
    requestedReasoning: NOTHING,
    confirmedModel: NOTHING,
    confirmedReasoning: NOTHING,
    ...overrides,
  };
}

function recordOf(
  runner: AgentPlanSessionRecord["runner"],
  effective: AgentPlanSessionRecord["effective"] = null,
): AgentPlanSessionRecord {
  return {
    runner,
    mode: "one_shot",
    instanceId: "instance-1",
    sessionId: null,
    processId: null,
    startedAt: null,
    turnEndedAt: null,
    endedAt: null,
    exit: null,
    closeout: "not_needed",
    leftoverProcesses: null,
    resultCode: null,
    requested: {
      runner,
      connectionId: "connection-1",
      connectionName: "Connection",
      model: "haiku",
      reasoningEffort: null,
      options: null,
      unattended: "none",
      mcp: false,
      directory: null,
    },
    effective,
    definition: null,
    contract: null,
    acceptance: null,
    events: [],
  };
}

const HAIKU: AgentCatalogModelName = {
  id: "claude-haiku-5-5",
  name: "Haiku 5.5",
  aliases: ["haiku"],
  contextWindow: 200_000,
};

describe("describeSessionIdentity", () => {
  beforeEach(() => {
    vi.mocked(logCaughtError).mockClear();
  });

  it("leaves a runner without model badges without identity", async () => {
    const read = vi.fn();

    const identity = await describeSessionIdentity(
      recordOf("api"),
      reportOf(),
      read,
    );

    expect(identity).toEqual({ contextWindow: null });
    expect(read).not.toHaveBeenCalled();
  });

  it("resolves a requested alias without a catalog reader", async () => {
    const identity = await describeSessionIdentity(
      recordOf("claude_code"),
      reportOf({ requestedModel: reported("haiku", "plan") }),
      undefined,
    );

    expect(identity.modelIdentity).toMatchObject({
      name: "haiku",
      status: "requested",
    });
    expect(identity.contextWindow).toBeNull();
  });

  it("names the model of an ACP usage report together with the catalog", async () => {
    const read = vi.fn(() => Promise.resolve([HAIKU]));

    const identity = await describeSessionIdentity(
      recordOf("claude_code", { model: "haiku" }),
      reportOf({
        requestedModel: reported("haiku", "plan"),
        confirmedModel: reported("claude-haiku-5-5", "acp_usage_report"),
      }),
      read,
    );

    expect(read).toHaveBeenCalledWith("connection-1");
    expect(identity.modelIdentity).toMatchObject({
      modelId: "claude-haiku-5-5",
      name: "Haiku 5.5",
      status: "confirmed",
    });
    expect(identity.contextWindow).toBe(200_000);
  });

  it("falls back to no configured model for a CLI event without effective values", async () => {
    const identity = await describeSessionIdentity(
      recordOf("claude_code"),
      reportOf({
        confirmedModel: reported("claude-haiku-5-5", "cli_stream_event"),
        confirmedReasoning: reported("high", "cli_stream_event"),
      }),
      () => Promise.resolve([HAIKU]),
    );

    expect(identity.modelIdentity?.modelId).toBe("claude-haiku-5-5");
    expect(identity.reasoning).toBeDefined();
  });

  it("takes a configuration option as the configured model", async () => {
    const identity = await describeSessionIdentity(
      recordOf("codex_cli", { model: "ignored" }),
      reportOf({
        requestedModel: reported("gpt-5", "plan"),
        confirmedModel: reported("gpt-5", "acp_config_option"),
      }),
      () => Promise.resolve([]),
    );

    expect(identity.modelIdentity).toMatchObject({
      modelId: "gpt-5",
      status: "confirmed",
    });
  });
});

describe("describeSessionIdentity catalog", () => {
  beforeEach(() => {
    vi.mocked(logCaughtError).mockClear();
  });

  it("shows the reported values when the catalog cannot be read", async () => {
    const failure = new Error("catalog down");

    const identity = await describeSessionIdentity(
      recordOf("claude_code"),
      reportOf({ requestedModel: reported("haiku", "plan") }),
      () => Promise.reject(failure),
    );

    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentSessionModelIdentity",
      failure,
    );
    expect(identity.modelIdentity?.name).toBe("haiku");
    expect(identity.contextWindow).toBeNull();
  });

  it("has no context window for a model the catalog does not list", async () => {
    const identity = await describeSessionIdentity(
      recordOf("claude_code"),
      reportOf({
        confirmedModel: reported("claude-other-1", "acp_usage_report"),
      }),
      () => Promise.resolve([{ id: "claude-haiku-5-5", name: "Haiku 5.5" }]),
    );

    expect(identity.contextWindow).toBeNull();
  });

  it("has no context window for a listed model that states none", async () => {
    const identity = await describeSessionIdentity(
      recordOf("claude_code"),
      reportOf({
        confirmedModel: reported("claude-haiku-5-5", "acp_usage_report"),
      }),
      () => Promise.resolve([{ id: "claude-haiku-5-5", name: "Haiku 5.5" }]),
    );

    expect(identity.contextWindow).toBeNull();
  });

  it("has no identity when nothing names a model", async () => {
    const identity = await describeSessionIdentity(
      recordOf("opencode"),
      reportOf(),
      undefined,
    );

    expect(identity.modelIdentity).toBeNull();
    expect(identity.contextWindow).toBeNull();
  });
});
