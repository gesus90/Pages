import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  compatibleRunnerCatalog,
  isRunnerCatalogCurrent,
  mergeRunnerCatalog,
} from "./RunnerCatalog";

import type { RunnerCatalog, RunnerMessage } from "@/definition/RunnerProtocol";

const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-01-01T00:00:00.000Z");

function interpreter(id: string): RunnerCatalog["interpreters"][number] {
  return {
    id,
    name: id,
    path: `/bin/${id}`,
    digest: "a".repeat(64),
    version: "1",
  };
}

function catalog(overrides: Partial<RunnerCatalog> = {}): RunnerCatalog {
  return {
    generation: 1,
    checkedAt: NOW.toISOString(),
    isComplete: true,
    areToolsComplete: true,
    interpreters: [],
    tools: [],
    removedInterpreterIds: [],
    ...overrides,
  };
}

function catalogMessage(
  incoming: RunnerCatalog | undefined,
): Extract<RunnerMessage, { type: "catalog" | "reconcile" }> {
  return incoming
    ? { version: 1, type: "catalog", sessionId: SESSION_ID, catalog: incoming }
    : {
        version: 1,
        type: "reconcile",
        sessionId: SESSION_ID,
        sequence: 0,
        jobs: [],
      };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("mergeRunnerCatalog", () => {
  it("marks the last inventory incomplete when the runner reports none", () => {
    const previous = catalog();

    expect(mergeRunnerCatalog(previous, catalogMessage(undefined))).toEqual({
      ...previous,
      isComplete: false,
    });
    expect(mergeRunnerCatalog(undefined, catalogMessage(undefined))).toBe(
      undefined,
    );
  });

  it("ignores an older or repeated generation", () => {
    const previous = catalog({ generation: 2 });

    expect(
      mergeRunnerCatalog(previous, catalogMessage(catalog({ generation: 2 }))),
    ).toBe(previous);
  });

  it("takes a first inventory as reported", () => {
    const incoming = catalog({
      interpreters: [interpreter("sh")],
      isComplete: false,
      areToolsComplete: false,
    });

    expect(mergeRunnerCatalog(undefined, catalogMessage(incoming))).toEqual({
      ...incoming,
      removedInterpreterIds: [],
    });
  });

  it("names profiles removed by a complete probe and keeps them listed", () => {
    const previous = catalog({
      interpreters: [interpreter("sh"), interpreter("py")],
    });
    const incoming = catalog({
      generation: 2,
      interpreters: [interpreter("sh")],
    });

    const merged = mergeRunnerCatalog(previous, catalogMessage(incoming));

    expect(merged?.interpreters.map((entry) => entry.id)).toEqual(["sh", "py"]);
    expect(merged?.removedInterpreterIds).toEqual(["py"]);
  });

  it("keeps tools, accounts and removals of the last probe after an incomplete one", () => {
    const tool = { tool: "codex" as const, version: "1" };
    const previous = catalog({
      tools: [tool],
      accounts: [{ id: "a", tools: [tool] }],
      removedInterpreterIds: ["old"],
    });
    const incoming = catalog({
      generation: 2,
      isComplete: false,
      areToolsComplete: false,
    });

    const merged = mergeRunnerCatalog(previous, catalogMessage(incoming));

    expect(merged).toMatchObject({
      tools: [tool],
      accounts: [{ id: "a", tools: [tool] }],
      removedInterpreterIds: ["old"],
    });
  });

  it("falls back to the incoming values without a previous inventory", () => {
    const incoming = catalog({ isComplete: false, areToolsComplete: false });

    expect(
      mergeRunnerCatalog(undefined, catalogMessage(incoming))
        ?.removedInterpreterIds,
    ).toEqual([]);
  });

  it("uses incoming tools and accounts after a complete tool probe", () => {
    const tool = { tool: "claude" as const, version: null };
    const previous = catalog();
    const incoming = catalog({
      generation: 2,
      tools: [tool],
      accounts: [{ id: "b", tools: [tool] }],
    });

    const merged = mergeRunnerCatalog(previous, catalogMessage(incoming));

    expect(merged).toMatchObject({
      tools: [tool],
      accounts: incoming.accounts,
    });
  });
});

describe("isRunnerCatalogCurrent", () => {
  it("requires a complete and fresh inventory", () => {
    expect(isRunnerCatalogCurrent(undefined)).toBe(false);
    expect(isRunnerCatalogCurrent(catalog({ isComplete: false }))).toBe(false);
    expect(isRunnerCatalogCurrent(catalog())).toBe(true);
    expect(
      isRunnerCatalogCurrent(
        catalog({ checkedAt: new Date(NOW.getTime() + 29_000).toISOString() }),
      ),
    ).toBe(true);
    expect(
      isRunnerCatalogCurrent(
        catalog({ checkedAt: new Date(NOW.getTime() + 31_000).toISOString() }),
      ),
    ).toBe(false);
    expect(
      isRunnerCatalogCurrent(
        catalog({ checkedAt: new Date(NOW.getTime() - 600_000).toISOString() }),
      ),
    ).toBe(false);
  });
});

describe("compatibleRunnerCatalog", () => {
  const tools = [
    { tool: "antigravity" as const, version: "1" },
    { tool: "codex" as const, version: "1" },
  ];

  it("passes through a missing inventory and a capable runner", () => {
    const current = catalog({ tools });

    expect(compatibleRunnerCatalog(undefined, "1.14.0")).toBeUndefined();
    expect(compatibleRunnerCatalog(current, "1.14.0")).toBe(current);
  });

  it("marks Antigravity incompatible for an older runner only", () => {
    const result = compatibleRunnerCatalog(catalog({ tools }), "1.13.0");

    expect(result?.tools).toEqual([
      {
        tool: "antigravity",
        version: "1",
        acp: { status: "incompatible", reason: "probe_failed" },
      },
      tools[1],
    ]);
  });
});
