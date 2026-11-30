import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { AGENT_READ_LIMITS } from "@/definition/AgentReadChunks";

import { createAgentCursor } from "./AgentCursor";
import { chunkAgentRead, readAgentChunkMaximum } from "./AgentReadChunking";

import type * as AgentCursorModule from "./AgentCursor";
import type { AgentReadChunk } from "@/definition/AgentReadChunks";

vi.mock("./AgentCursor", async (importOriginal) => {
  const actual = await importOriginal<typeof AgentCursorModule>();
  return { ...actual, createAgentCursor: vi.fn(actual.createAgentCursor) };
});

const minimum = AGENT_READ_LIMITS.minimumChunkBytes;

function asChunk(value: unknown): AgentReadChunk["chunk"] {
  return (value as AgentReadChunk).chunk;
}

function cursorContext(
  result: unknown,
  maximum: number,
  context = "ctx",
): string {
  const sha = createHash("sha256").update(JSON.stringify(result)).digest("hex");
  return JSON.stringify([context, maximum, sha]);
}

describe("readAgentChunkMaximum", () => {
  it("defaults to the chunk size", () => {
    expect(readAgentChunkMaximum(undefined)).toBe(AGENT_READ_LIMITS.chunkBytes);
  });

  it("accepts a valid budget", () => {
    expect(readAgentChunkMaximum(minimum)).toBe(minimum);
  });

  it.each(["1024", 1.5, minimum - 1, AGENT_READ_LIMITS.chunkBytes + 1])(
    "rejects %s",
    (input) => {
      expect(() => readAgentChunkMaximum(input)).toThrow(
        expect.objectContaining({ code: "INVALID_REQUEST" }),
      );
    },
  );
});

describe("chunkAgentRead", () => {
  it("returns small results unchanged", () => {
    const result = { a: 1 };
    expect(chunkAgentRead(result, { context: "ctx" })).toBe(result);
  });

  it("chunks small results when a budget is requested", () => {
    const chunk = asChunk(
      chunkAgentRead({ a: 1 }, { context: "ctx", maxBytes: minimum }),
    );
    expect(chunk.text).toBe('{"a":1}');
    expect(chunk.nextCursor).toBeNull();
  });

  it("walks a large result with continuation cursors", () => {
    const result = { text: "a".repeat(3000) };
    const parts: string[] = [];
    let cursor: string | undefined;
    do {
      const chunk = asChunk(
        chunkAgentRead(result, { context: "ctx", maxBytes: minimum, cursor }),
      );
      parts.push(chunk.text);
      cursor = chunk.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.join("")).toBe(JSON.stringify(result));
  });

  it("never splits a multi-byte character", () => {
    const result = { text: "é".repeat(2000) };
    const parts: string[] = [];
    let cursor: string | undefined;
    do {
      const chunk = asChunk(
        chunkAgentRead(result, { context: "ctx", maxBytes: minimum, cursor }),
      );
      parts.push(chunk.text);
      cursor = chunk.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(parts.join("")).toBe(JSON.stringify(result));
  });

  it.each(["abc", "-1", "100000"])("rejects offset %s", (offset) => {
    const result = { text: "a" };
    const cursor = createAgentCursor(cursorContext(result, minimum), offset);
    expect(() =>
      chunkAgentRead(result, { context: "ctx", maxBytes: minimum, cursor }),
    ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
  });

  it("rejects an offset inside a multi-byte character", () => {
    const result = { text: "é" };
    const cursor = createAgentCursor(cursorContext(result, minimum), "10");
    expect(() =>
      chunkAgentRead(result, { context: "ctx", maxBytes: minimum, cursor }),
    ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
  });

  it("fails when no chunk fits the budget", () => {
    vi.mocked(createAgentCursor).mockReturnValue("c".repeat(2000));
    expect(() =>
      chunkAgentRead(
        { text: "a".repeat(3000) },
        { context: "ctx", maxBytes: minimum },
      ),
    ).toThrow(expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }));
    vi.mocked(createAgentCursor).mockReset();
  });
});
