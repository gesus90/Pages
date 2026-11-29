import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  agentToolCombination,
  resolvePublishedCombination,
} from "./AgentToolCombinations";

import type {
  AgentToolLocation,
  AgentToolPairLocations,
  AgentToolStorage,
} from "./AgentToolContracts";
import type { AgentToolId } from "@/definition/AgentTools";

function location(
  file: string,
  overrides: Partial<AgentToolLocation> = {},
): AgentToolLocation {
  return {
    file,
    source: "managed",
    release: `/r/${file}`,
    version: "1.0.0",
    ...overrides,
  };
}

function storage(
  lock?: AgentToolStorage["lock"],
  currentPair?: AgentToolStorage["currentPair"],
): AgentToolStorage {
  return {
    root: "/root",
    home: vi.fn(),
    current: vi.fn(),
    candidate: vi.fn(),
    activate: vi.fn(),
    previous: vi.fn(),
    discard: vi.fn(),
    remove: vi.fn(),
    readEnabled: vi.fn(),
    writeEnabled: vi.fn(),
    lock,
    currentPair,
  };
}

describe("agentToolCombination", () => {
  it("pairs a CLI and its adapter from either id", () => {
    const fromCli = agentToolCombination("codex");
    const fromAdapter = agentToolCombination("codex_acp");
    expect(fromCli.ids).toEqual(["codex", "codex_acp"]);
    expect(fromAdapter.ids).toEqual(fromCli.ids);
    expect(fromCli.cli.id).toBe("codex");
    expect(fromCli.adapter?.id).toBe("codex_acp");
  });

  it("returns a lone tool without an adapter", () => {
    const lone = agentToolCombination("node");
    expect(lone.adapter).toBeNull();
    expect(lone.ids).toEqual(["node"]);
  });
});

describe("resolvePublishedCombination", () => {
  const ids = new Set<AgentToolId>(["codex", "codex_acp"]);
  const cliLocation = location("cli");
  const adapterLocation = location("adapter");
  const ensure = vi.fn((id: AgentToolId) =>
    Promise.resolve(id === "codex" ? cliLocation : adapterLocation),
  );

  beforeEach(() => {
    ensure.mockClear();
  });

  it("accepts tools whose storage has no pair reading", async () => {
    const result = await resolvePublishedCombination(storage(), ids, ensure);
    expect(result.get("codex")).toBe(cliLocation);
  });

  it("skips a missing pair and tools without an adapter in the set", async () => {
    const currentPair = vi.fn(() => Promise.resolve(null));
    await resolvePublishedCombination(
      storage(undefined, currentPair),
      ids,
      ensure,
    );
    await resolvePublishedCombination(
      storage(undefined, currentPair),
      new Set<AgentToolId>(["codex"]),
      ensure,
    );
    expect(currentPair).toHaveBeenCalledTimes(1);
  });

  it("accepts a pair equal to the resolved generations", async () => {
    const pair: AgentToolPairLocations = {
      cli: cliLocation,
      adapter: adapterLocation,
    };
    await resolvePublishedCombination(
      storage(
        undefined,
        vi.fn(() => Promise.resolve(pair)),
      ),
      ids,
      ensure,
    );
    expect(ensure).toHaveBeenCalledTimes(2);
  });

  it("accepts external tools that have no published generation", async () => {
    const external = location("ext", { source: "system" });
    const result = await resolvePublishedCombination(
      storage(
        undefined,
        vi.fn(() => Promise.resolve({ cli: null, adapter: null })),
      ),
      ids,
      () => Promise.resolve(external),
    );
    expect(result.size).toBe(2);
  });

  it("resolves again after a switch and then succeeds", async () => {
    const currentPair = vi
      .fn<NonNullable<AgentToolStorage["currentPair"]>>()
      .mockResolvedValueOnce({ cli: location("other"), adapter: null })
      .mockResolvedValue({ cli: cliLocation, adapter: adapterLocation });
    await resolvePublishedCombination(
      storage(undefined, currentPair),
      ids,
      ensure,
    );
    expect(ensure).toHaveBeenCalledTimes(4);
  });

  it("treats a tool that was not resolved as published", async () => {
    const shrinking = new Set<AgentToolId>(ids);
    const result = await resolvePublishedCombination(
      storage(
        undefined,
        vi.fn(() => Promise.resolve({ cli: cliLocation, adapter: null })),
      ),
      shrinking,
      (id) => {
        shrinking.delete("codex_acp");
        return ensure(id);
      },
    );
    expect(result.has("codex_acp")).toBe(false);
  });

  it("rejects a managed tool without a published generation", async () => {
    const currentPair = vi.fn(() =>
      Promise.resolve({ cli: null, adapter: null }),
    );
    await expect(
      resolvePublishedCombination(storage(undefined, currentPair), ids, ensure),
    ).rejects.toMatchObject({ diagnostic: "update_running" });
    expect(currentPair).toHaveBeenCalledTimes(3);
  });
});
