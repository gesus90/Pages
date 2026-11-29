import { beforeEach, describe, expect, it, vi } from "vitest";

const { canUseAgentConnection } = vi.hoisted(() => ({
  canUseAgentConnection: vi.fn(),
}));

vi.mock("../agents/AgentConnectionAccess", () => ({ canUseAgentConnection }));

import {
  findSpeechModel,
  listSpeechModels,
  unlistedSpeechModelStatus,
} from "./SpeechModels";
import {
  SPEECH_SIMULATION_CONNECTION,
  SPEECH_SIMULATION_MODEL,
  SPEECH_SIMULATION_SHORT_LIMIT_MS,
} from "./SpeechSimulation";

import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { SpeechSimulationMode } from "./SpeechSimulation";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

interface Connection {
  readonly id: string;
  readonly provider: string;
  readonly isActive: boolean;
  readonly hasApiKey: boolean;
}

interface Model {
  readonly id: string;
  readonly inputModalities?: readonly string[];
  readonly outputModalities?: readonly string[];
}

const TRANSCRIPTION: Omit<Model, "id"> = {
  inputModalities: ["audio"],
  outputModalities: ["transcription"],
};
const CHAT: Omit<Model, "id"> = {
  inputModalities: ["audio"],
  outputModalities: ["text"],
};

function connectionOf(
  id: string,
  overrides: Partial<Connection> = {},
): Connection {
  return {
    id,
    provider: "openrouter",
    isActive: true,
    hasApiKey: true,
    ...overrides,
  };
}

function repositoryOf(
  connections: readonly Connection[],
  models: readonly Model[],
): AgentConnectionRepository {
  return doubleOf<AgentConnectionRepository>({
    list: async () => connections,
    find: async (id: string) =>
      connections.find((entry) => entry.id === id) ?? null,
    catalogs: () => ({ find: async () => ({ models }) }),
  });
}

const INACTIVE: SpeechSimulationMode = { isActive: false, scenario: "ok" };
const viewer = doubleOf<AgentViewer>({});

beforeEach(() => {
  canUseAgentConnection.mockReset();
  canUseAgentConnection.mockResolvedValue(true);
});

describe("listSpeechModels", () => {
  it("lists transcription models of usable OpenRouter connections", async () => {
    const connections = repositoryOf(
      [
        connectionOf("a"),
        connectionOf("off", { isActive: false }),
        connectionOf("nokey", { hasApiKey: false }),
        connectionOf("cli", { provider: "codex" }),
      ],
      [
        { id: "stt", ...TRANSCRIPTION },
        { id: "chat", ...CHAT },
      ],
    );

    const entries = await listSpeechModels(
      { connections, simulation: INACTIVE },
      null,
    );

    expect(entries.map((entry) => entry.choice.model)).toEqual(["stt"]);
    expect(entries[0]?.choice.isSpeechCapable).toBe(true);
    expect(entries[0]?.connection?.id).toBe("a");
    expect(entries[0]?.limitMs).toBeNull();
    expect(canUseAgentConnection).not.toHaveBeenCalled();
  });

  it("leaves out connections outside the viewer's scope", async () => {
    canUseAgentConnection.mockResolvedValue(false);
    const connections = repositoryOf(
      [connectionOf("a")],
      [{ id: "stt", ...TRANSCRIPTION }],
    );

    expect(
      await listSpeechModels({ connections, simulation: INACTIVE }, viewer),
    ).toEqual([]);
  });

  it("adds the simulation last with the short limit of its scenario", async () => {
    const connections = repositoryOf(
      [connectionOf("a")],
      [{ id: "stt", ...TRANSCRIPTION }],
    );

    const short = await listSpeechModels(
      {
        connections,
        simulation: { isActive: true, scenario: "short_limit" },
      },
      viewer,
    );
    const plain = await listSpeechModels(
      { connections, simulation: { isActive: true, scenario: "ok" } },
      viewer,
    );

    expect(short.map((entry) => entry.choice.model)).toEqual([
      "stt",
      SPEECH_SIMULATION_MODEL,
    ]);
    expect(short[1]?.limitMs).toBe(SPEECH_SIMULATION_SHORT_LIMIT_MS);
    expect(short[1]?.connection).toBeNull();
    expect(plain[1]?.limitMs).toBeNull();
  });
});

describe("findSpeechModel", () => {
  it("finds a saved choice and returns null otherwise", async () => {
    const connections = repositoryOf(
      [connectionOf("a")],
      [{ id: "stt", ...TRANSCRIPTION }],
    );
    const entries = await listSpeechModels(
      { connections, simulation: INACTIVE },
      null,
    );

    expect(findSpeechModel(entries, null)).toBeNull();
    expect(findSpeechModel(entries, { connectionId: "a", model: "stt" })).toBe(
      entries[0],
    );
    expect(
      findSpeechModel(entries, {
        connectionId: SPEECH_SIMULATION_CONNECTION,
        model: "stt",
      }),
    ).toBeNull();
  });
});

describe("unlistedSpeechModelStatus", () => {
  const selection = { connectionId: "a", model: "m" };

  async function statusOf(
    connections: readonly Connection[],
    models: readonly Model[],
  ): Promise<string> {
    return unlistedSpeechModelStatus(
      { connections: repositoryOf(connections, models), simulation: INACTIVE },
      viewer,
      selection,
    );
  }

  it("reports an unavailable connection", async () => {
    expect(await statusOf([], [])).toBe("modelUnavailable");
    expect(await statusOf([connectionOf("a", { provider: "codex" })], [])).toBe(
      "modelUnavailable",
    );
    canUseAgentConnection.mockResolvedValue(false);
    expect(await statusOf([connectionOf("a")], [])).toBe("modelUnavailable");
  });

  it("reports a model missing from, unsuitable in or still in the catalog", async () => {
    expect(await statusOf([connectionOf("a")], [])).toBe("modelNotInCatalog");
    expect(await statusOf([connectionOf("a")], [{ id: "m", ...CHAT }])).toBe(
      "modelUnsuitable",
    );
    expect(
      await statusOf([connectionOf("a")], [{ id: "m", ...TRANSCRIPTION }]),
    ).toBe("modelUnavailable");
  });
});
