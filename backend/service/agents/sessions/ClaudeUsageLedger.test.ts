import { describe, expect, it } from "vitest";

import {
  allocateClaudeTokens,
  applyClaudeObservation,
  ledgerTotals,
} from "./ClaudeUsageLedger";

import type {
  ClaudeLedger,
  ClaudeModelUsage,
  ClaudeUsageObservation,
} from "@/definition/ClaudeUsage";

function usage(
  model: string,
  input: number | null,
  output: number | null = input,
  cache: readonly [number | null, number | null] = [null, null],
): ClaudeModelUsage {
  return {
    model,
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cache[0],
    cacheWriteTokens: cache[1],
  };
}

const EMPTY: ClaudeLedger = { settled: [], messages: {}, seen: [] };

function observation(
  kind: ClaudeUsageObservation["kind"],
  id: string,
  models: readonly ClaudeModelUsage[],
): ClaudeUsageObservation {
  return { sessionId: "session-1", id, kind, models: [...models] };
}

describe("ledgerTotals", () => {
  it("adds provisional messages to the settled total of the same model", () => {
    const totals = ledgerTotals({
      settled: [usage("a", 10, 1)],
      messages: { m1: usage("a", 5, 2), m2: usage("b", 7, 3) },
      seen: [],
    });

    expect(totals).toEqual([usage("a", 15, 3), usage("b", 7, 3)]);
  });

  it("returns nothing for an empty ledger", () => {
    expect(ledgerTotals(EMPTY)).toEqual([]);
  });
});

describe("applyClaudeObservation", () => {
  it("ignores an observation that was seen before", () => {
    const ledger = { ...EMPTY, seen: ["prompt:p1"] };

    expect(
      applyClaudeObservation(ledger, observation("prompt", "p1", [])),
    ).toBe(ledger);
  });

  it("settles a prompt by adding to a known model and appending a new one", () => {
    const ledger = { ...EMPTY, settled: [usage("a", 10, 1)] };

    const next = applyClaudeObservation(
      ledger,
      observation("prompt", "p1", [usage("a", 5, 2), usage("b", 1, 1)]),
    );

    expect(next.settled).toEqual([usage("a", 15, 3), usage("b", 1, 1)]);
    expect(next.seen).toEqual(["prompt:p1"]);
  });

  it("replaces the reading of a message by its identity", () => {
    const next = applyClaudeObservation(
      { ...EMPTY, messages: { m1: usage("a", 1) } },
      observation("message", "m1", [usage("a", 4)]),
    );

    expect(next.messages).toEqual({ m1: usage("a", 4) });
  });

  it("keeps the ledger for a message without a model", () => {
    const next = applyClaudeObservation(
      EMPTY,
      observation("message", "m1", []),
    );

    expect(next).toBe(EMPTY);
  });

  it("settles a total, never lowering counters and never charging replays twice", () => {
    const ledger: ClaudeLedger = {
      settled: [usage("a", 10, 20, [5, null]), usage("kept", 3)],
      messages: { m1: usage("a", 1) },
      seen: ["prompt:p0"],
    };

    const next = applyClaudeObservation(
      ledger,
      observation("total", "t1", [
        usage("a", 4, 30, [null, 6]),
        usage("fresh", 2),
      ]),
    );

    expect(next.settled).toEqual([
      usage("kept", 3),
      usage("a", 10, 30, [5, 6]),
      usage("fresh", 2),
    ]);
    expect(next.messages).toEqual({});
    expect(next.seen).toEqual(["prompt:p0", "total:t1", "message:m1"]);
  });
});

describe("allocateClaudeTokens", () => {
  it("allocates the growth of a reading to the turn", () => {
    const allocated = allocateClaudeTokens(
      [usage("a", 10, 10, [1, null])],
      [usage("a", 15, 12, [4, null])],
      [],
    );

    expect(allocated).toEqual([usage("a", 5, 2, [3, null])]);
  });

  it("adds the growth to what the turn already holds and never goes negative", () => {
    const allocated = allocateClaudeTokens(
      [usage("a", 10)],
      [usage("a", 8)],
      [usage("a", 3)],
    );

    expect(allocated).toEqual([usage("a", 1, 1)]);
    expect(
      allocateClaudeTokens([usage("a", 10)], [usage("a", 1)], [usage("a", 2)]),
    ).toEqual([usage("a", 0, 0)]);
  });

  it("keeps a model the turn owns without growth", () => {
    expect(
      allocateClaudeTokens([usage("a", 5)], [usage("a", 5)], [usage("a", 2)]),
    ).toEqual([usage("a", 2)]);
  });

  it("drops a known model that did not grow and keeps a new one", () => {
    const allocated = allocateClaudeTokens(
      [usage("old", 5)],
      [usage("old", 5), usage("new", 0)],
      [],
    );

    expect(allocated).toEqual([usage("new", 0)]);
  });

  it("keeps what the turn holds for a model the reading no longer lists", () => {
    expect(allocateClaudeTokens([usage("a", 4)], [], [usage("a", 2)])).toEqual([
      usage("a", 0),
    ]);
  });

  it("reports a field no reading carries as unknown", () => {
    expect(
      allocateClaudeTokens([], [usage("a", 1, null)], [])[0],
    ).toMatchObject({ inputTokens: 1, outputTokens: null });
  });
});
