import { beforeEach, describe, expect, it, vi } from "vitest";

import { canUseAgentConnection } from "../agents/AgentConnectionAccess";
import {
  findSpeechSynthesisModel,
  listSpeechSynthesisModels,
} from "./SpeechSynthesisModels";

import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentCatalogModel } from "@/definition/AgentModelCatalog";

vi.mock("../agents/AgentConnectionAccess", () => ({
  canUseAgentConnection: vi.fn(),
}));

const VIEWER = { id: "viewer" } as unknown as AgentViewer;

function connection(
  overrides: Partial<AgentConnectionRecord> = {},
): AgentConnectionRecord {
  return {
    isActive: true,
    id: "c1",
    name: "OpenRouter",
    provider: "openrouter",
    hasApiKey: true,
    testModel: null,
    reasoningEffort: null,
    cliLoggedInAt: null,
    cliAccountLabel: null,
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function model(
  id: string,
  extra: Partial<AgentCatalogModel> = {},
): AgentCatalogModel {
  return {
    id,
    name: id,
    contextWindow: null,
    promptPrice: null,
    completionPrice: null,
    isFree: false,
    reasoning: "none",
    reasoningEfforts: [],
    defaultReasoningEffort: null,
    ...extra,
  };
}

function repository(
  records: readonly AgentConnectionRecord[],
  models: readonly AgentCatalogModel[],
): AgentConnectionRepository {
  return {
    list: vi.fn().mockResolvedValue(records),
    catalogs: () => ({ find: vi.fn().mockResolvedValue({ models }) }),
  } as unknown as AgentConnectionRepository;
}

const OFF = { isActive: false, scenario: "ok" } as const;

beforeEach(() => {
  vi.mocked(canUseAgentConnection).mockReset().mockResolvedValue(true);
});

describe("listSpeechSynthesisModels", () => {
  it("lists only speech output models of usable OpenRouter connections", async () => {
    const connections = repository(
      [
        connection(),
        connection({ id: "c2", isActive: false }),
        connection({ id: "c3", hasApiKey: false }),
        connection({ id: "c4", provider: "claude" as never }),
      ],
      [
        model("tts-a", {
          outputModalities: ["speech"],
          supportedVoices: ["v"],
        }),
        model("tts-b", { outputModalities: ["speech"] }),
        model("chat", { outputModalities: ["text"] }),
      ],
    );

    const entries = await listSpeechSynthesisModels(
      { connections, simulation: OFF },
      null,
    );

    expect(entries.map((entry) => entry.choice.model)).toEqual([
      "tts-a",
      "tts-b",
    ]);
    expect(entries[0]?.voices).toEqual(["v"]);
    expect(entries[1]?.voices).toBeNull();
    expect(canUseAgentConnection).not.toHaveBeenCalled();
  });

  it("skips connections the viewer may not use", async () => {
    vi.mocked(canUseAgentConnection).mockResolvedValue(false);
    const connections = repository(
      [connection()],
      [model("tts-a", { outputModalities: ["speech"] })],
    );

    expect(
      await listSpeechSynthesisModels({ connections, simulation: OFF }, VIEWER),
    ).toEqual([]);
  });

  it("keeps connections the viewer may use", async () => {
    const connections = repository(
      [connection()],
      [model("tts-a", { outputModalities: ["speech"] })],
    );

    const entries = await listSpeechSynthesisModels(
      { connections, simulation: OFF },
      VIEWER,
    );

    expect(entries).toHaveLength(1);
  });

  it("appends the simulation with its voices", async () => {
    const entries = await listSpeechSynthesisModels(
      {
        connections: repository([], []),
        simulation: { isActive: true, scenario: "ok" },
      },
      null,
    );

    expect(entries).toHaveLength(1);
    expect(entries[0]?.connection).toBeNull();
    expect(entries[0]?.voices?.length).toBeGreaterThan(0);
  });

  it("offers the simulation without voices in the no_voices scenario", async () => {
    const entries = await listSpeechSynthesisModels(
      {
        connections: repository([], []),
        simulation: { isActive: true, scenario: "no_voices" },
      },
      null,
    );

    expect(entries[0]?.voices).toBeNull();
  });
});

describe("findSpeechSynthesisModel", () => {
  it("finds the entry of a saved choice", async () => {
    const entries = await listSpeechSynthesisModels(
      {
        connections: repository([], []),
        simulation: { isActive: true, scenario: "ok" },
      },
      null,
    );
    const choice = entries[0]?.choice;

    expect(
      findSpeechSynthesisModel(entries, {
        connectionId: choice?.connectionId ?? "",
        model: choice?.model ?? "",
      }),
    ).toBe(entries[0]);
    expect(
      findSpeechSynthesisModel(entries, { connectionId: "x", model: "y" }),
    ).toBeNull();
    expect(findSpeechSynthesisModel(entries, null)).toBeNull();
  });
});
