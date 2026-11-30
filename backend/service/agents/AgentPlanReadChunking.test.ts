import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { createAgentCursor } from "./AgentCursor";
import { chunkPlanRead } from "./AgentPlanReadChunking";

import type { AgentPlanRead } from "@/definition/AgentPlanOperations";
import type { AgentReadChunk } from "@/definition/AgentReadChunks";

function planRead(value: unknown): AgentPlanRead {
  return value as AgentPlanRead;
}

function chunkOf(
  value: AgentPlanRead | AgentReadChunk,
): AgentReadChunk["chunk"] {
  if (!("chunk" in value)) throw new Error("expected a chunk");
  return value.chunk;
}

function contextOf(sha256: string, maximum: number): string {
  return JSON.stringify(["context", maximum, sha256]);
}

afterEach(() => vi.restoreAllMocks());

describe("chunkPlanRead", () => {
  it("returns a small result unchanged", () => {
    const result = planRead({ id: "plan" });
    expect(chunkPlanRead(result, { context: "context" })).toBe(result);
  });

  it("chunks when the caller sets a budget and follows the cursor", () => {
    const result = planRead({ text: "a".repeat(3000) });
    const first = chunkOf(
      chunkPlanRead(result, { context: "context", maxBytes: 1024 }),
    );
    expect(first.offsetBytes).toBe(0);
    expect(first.nextCursor).not.toBeNull();
    let text = first.text;
    let cursor = first.nextCursor;
    while (cursor !== null) {
      const next = chunkOf(
        chunkPlanRead(result, { context: "context", maxBytes: 1024, cursor }),
      );
      text += next.text;
      cursor = next.nextCursor;
    }
    expect(text).toBe(JSON.stringify(result));
  });

  it("chunks a result that exceeds the default budget", () => {
    const result = planRead({ text: "a".repeat(70_000) });
    const chunk = chunkOf(chunkPlanRead(result, { context: "context" }));
    expect(chunk.totalBytes).toBeGreaterThan(65_536);
  });

  it("chunks when only a cursor is present", () => {
    const result = planRead({ text: "a".repeat(3000) });
    const first = chunkOf(
      chunkPlanRead(result, { context: "context", maxBytes: 1024 }),
    );
    const next = chunkOf(
      chunkPlanRead(result, {
        context: "context",
        maxBytes: 1024,
        cursor: first.nextCursor,
      }),
    );
    expect(next.offsetBytes).toBe(first.byteLength);
  });

  it("never splits a multibyte character", () => {
    for (const character of ["é", "€", "😀"]) {
      const result = planRead({ text: character.repeat(1500) });
      let cursor: string | null = null;
      let text = "";
      do {
        const chunk = chunkOf(
          chunkPlanRead(result, {
            context: "context",
            maxBytes: 1024,
            cursor: cursor ?? undefined,
          }),
        );
        text += chunk.text;
        cursor = chunk.nextCursor;
      } while (cursor !== null);
      expect(text).toBe(JSON.stringify(result));
    }
  });

  it("refuses an invalid budget", () => {
    expect(() =>
      chunkPlanRead(planRead({}), { context: "context", maxBytes: 10 }),
    ).toThrow(AgentOperationError);
  });

  it("refuses a chunk that cannot fit its budget", () => {
    vi.spyOn(Buffer, "byteLength").mockReturnValue(Number.MAX_SAFE_INTEGER);
    expect(() =>
      chunkPlanRead(planRead({ text: "a" }), {
        context: "context",
        maxBytes: 1024,
      }),
    ).toThrow(AgentOperationError);
  });
});

describe("offsets", () => {
  const result = planRead({ text: "é".repeat(1500) });
  const { sha256, totalBytes } = chunkOf(
    chunkPlanRead(result, { context: "context", maxBytes: 1024 }),
  );
  const cursorAt = (offset: string): string =>
    createAgentCursor(contextOf(sha256, 1024), offset);

  it.each([
    ["not a number", "abc"],
    ["negative", "-1"],
    ["at the end", String(totalBytes)],
    ["fractional", "1.5"],
  ])("refuses an offset that is %s", (label, offset) => {
    expect(() =>
      chunkPlanRead(result, {
        context: "context",
        maxBytes: 1024,
        cursor: cursorAt(offset),
      }),
    ).toThrow(AgentOperationError);
  });

  it("refuses an offset inside a multibyte character", () => {
    // The text starts after `{"text":"` (9 bytes), so offset 10 splits "é".
    expect(() =>
      chunkPlanRead(result, {
        context: "context",
        maxBytes: 1024,
        cursor: cursorAt("10"),
      }),
    ).toThrow(AgentOperationError);
  });

  it("refuses a cursor of another read", () => {
    expect(() =>
      chunkPlanRead(result, {
        context: "other",
        maxBytes: 1024,
        cursor: cursorAt("0"),
      }),
    ).toThrow(AgentOperationError);
  });
});

describe("serialization", () => {
  it("matches JSON.stringify for nested values", () => {
    const result = planRead({
      list: [1, undefined, () => 1, Symbol("s"), { a: null }, [], "x"],
      skipped: undefined,
      callback: () => 1,
      symbol: Symbol("s"),
      flag: false,
      nested: { empty: {}, text: "line\n" },
    });
    const chunk = chunkOf(
      chunkPlanRead(result, { context: "context", maxBytes: 65_536 }),
    );
    expect(chunk.text).toBe(JSON.stringify(result));
  });

  it("refuses a value that is not JSON", () => {
    expect(() =>
      chunkPlanRead(planRead(undefined), { context: "context" }),
    ).toThrow(TypeError);
  });
});
