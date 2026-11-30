import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { AgentError } from "@/backend/error/AgentErrors";
import { emptyAgentConfiguration } from "@/definition/AgentConfiguration";

import { PageAgentService } from "./PageAgentService";
import { PageAgentOperationService } from "./PageAgentOperationService";

import type { AgentProfileDirectory } from "@/definition/AgentProfile";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { PageAgent, PageAgentModel } from "@/definition/PageAgent";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
}));

function identity(): AgentIdentity {
  return JSON.parse('{"userId":"user-1"}');
}

const IDENTITY = identity();

function resultOf(response: unknown): {
  readonly agents: readonly { readonly revision: number }[];
} {
  return JSON.parse(JSON.stringify(response)).result;
}

function fakeOf<T extends object>(
  type: { readonly prototype: T },
  members: Partial<T>,
): T {
  return Object.assign(Object.create(type.prototype), members);
}

const DIRECTORY: AgentProfileDirectory = {
  persons: [],
  groups: [],
  departments: [],
};

function agent(overrides: Partial<PageAgent> = {}): PageAgent {
  return {
    id: "a1",
    ownerId: "user-1",
    name: "Agent",
    modelProfileId: "m1",
    model: "model",
    reasoningEffort: null,
    configuration: emptyAgentConfiguration(),
    hasDeletedTargets: false,
    revision: 3,
    canEdit: true,
    availability: { isUsable: true, reason: null, personalChoices: [] },
    provider: "codex_cli",
    ...overrides,
  };
}

function model(id: string): PageAgentModel {
  return {
    id,
    connectionId: "c1",
    name: "Model",
    model: "m",
    reasoning: "unknown",
    reasoningEfforts: [],
    catalogDefaultReasoningEffort: null,
    reasoningEffort: null,
    provider: "codex_cli",
  };
}

function serviceFor(agents: readonly PageAgent[]): {
  readonly service: PageAgentOperationService;
  readonly models: ReturnType<typeof vi.fn>;
} {
  const models = vi.fn(async () => [model("m1")]);
  const fake: Pick<PageAgentService, "models" | "visibleAgents"> = {
    models,
    visibleAgents: async () => ({ agents, directory: DIRECTORY }),
  };
  const service = new PageAgentOperationService({
    database: { transaction: vi.fn() },
    agents: fakeOf(PageAgentService, fake),
  });
  return { service, models };
}

describe("PageAgentOperationService", () => {
  it("lists agents with defaults for a missing revision and provider", async () => {
    const { service } = serviceFor([
      agent({
        revision: undefined,
        provider: null,
        configuration: { ...emptyAgentConfiguration(), run: undefined },
      }),
      agent({ id: "a0", provider: null }),
      agent({ id: "a2" }),
    ]);
    const response = await service.handle(IDENTITY, "agents.list", undefined);
    expect(response).toMatchObject({
      apiVersion: "1",
      result: { total: 3, nextCursor: null },
    });
    const result = resultOf(response);
    expect(result.agents[0].revision).toBe(1);
    expect(result.agents[2].revision).toBe(3);
  });

  it("lists models", async () => {
    const { service } = serviceFor([]);
    const response = await service.handle(IDENTITY, "agents.models.list", {});
    expect(response).toMatchObject({
      result: { models: [{ modelProfileId: "m1", isDefault: false }] },
    });
  });

  it("reads a visible agent", async () => {
    const { service } = serviceFor([agent()]);
    const response = await service.handle(IDENTITY, "agents.read", {
      agentId: "a1",
    });
    expect(response).toMatchObject({ result: { agent: { id: "a1" } } });
  });

  it("answers a hidden agent like a missing one", async () => {
    const { service } = serviceFor([agent()]);
    await expect(
      service.handle(IDENTITY, "agents.read", { agentId: "other" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses a response above the byte budget", async () => {
    const big = emptyAgentConfiguration();
    const { service } = serviceFor([
      agent({ configuration: { ...big, markdown: "x".repeat(1_100_000) } }),
    ]);
    await expect(
      service.handle(IDENTITY, "agents.list", {}),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("retires write operations", async () => {
    const { service } = serviceFor([]);
    await expect(
      service.handle(IDENTITY, "agents.create", {}),
    ).rejects.toMatchObject({
      code: "INVALID_REQUEST",
      details: { reason: "operation_retired" },
    });
  });

  it("returns null for foreign operations", async () => {
    const { service } = serviceFor([]);
    expect(await service.handle(IDENTITY, "other.op", {})).toBeNull();
  });

  it("translates management errors", async () => {
    const { service, models } = serviceFor([]);
    models.mockRejectedValueOnce(new AgentError("profile_not_found"));
    await expect(
      service.handle(IDENTITY, "agents.models.list", {}),
    ).rejects.toBeInstanceOf(AgentOperationError);
  });
});
