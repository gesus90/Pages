import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  createAgentCursor,
  pageAgentEntries,
  readAgentCursor,
} from "./AgentCursor";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const entries = [{ id: "c" }, { id: "a" }, { id: "b" }];

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

describe("readAgentCursor", () => {
  it("reads no cursor as the start", () => {
    expect(readAgentCursor({ context: "x" })).toBeNull();
    expect(readAgentCursor({ context: "x", cursor: null })).toBeNull();
  });

  it("round-trips a cursor of the same context", () => {
    const cursor = createAgentCursor("x", "b");
    expect(readAgentCursor({ context: "x", cursor })).toBe("b");
  });

  it("refuses a cursor of another context, shape or type", () => {
    const refused = [
      12,
      "a".repeat(2049),
      "%%%not-json",
      encode("text"),
      encode(null),
      encode({ context: "x", after: "a" }),
      encode({ version: 2 }),
      createAgentCursor("other", "a"),
      encode({ version: 1, context: "x" }),
    ];
    for (const cursor of refused)
      expect(() => readAgentCursor({ context: "x", cursor })).toThrow(
        AgentOperationError,
      );
    const hash = createHash("sha256").update("x").digest("hex");
    expect(() =>
      readAgentCursor({
        context: "x",
        cursor: encode({ version: 1, context: hash, after: 5 }),
      }),
    ).toThrow(AgentOperationError);
  });
});

describe("pageAgentEntries", () => {
  it("sorts by identifier and reports the total", () => {
    const page = pageAgentEntries(entries, { context: "x" });
    expect(page.entries.map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(page.total).toBe(3);
    expect(page.nextCursor).toBeNull();
  });

  it("continues after the cursor", () => {
    const first = pageAgentEntries(entries, { context: "x", limit: 1 });
    expect(first.entries).toEqual([{ id: "a" }]);
    expect(first.nextCursor).not.toBeNull();
    const second = pageAgentEntries(entries, {
      context: "x",
      limit: 5,
      cursor: first.nextCursor,
    });
    expect(second.entries.map(({ id }) => id)).toEqual(["b", "c"]);
  });

  it("keeps the repository order when asked and continues behind the id", () => {
    const first = pageAgentEntries(entries, {
      context: "x",
      limit: 2,
      preserveOrder: true,
    });
    expect(first.entries.map(({ id }) => id)).toEqual(["c", "a"]);
    const second = pageAgentEntries(entries, {
      context: "x",
      preserveOrder: true,
      cursor: first.nextCursor,
    });
    expect(second.entries).toEqual([{ id: "b" }]);
  });

  it("refuses an unknown id in an ordered continuation", () => {
    expect(() =>
      pageAgentEntries(entries, {
        context: "x",
        preserveOrder: true,
        cursor: createAgentCursor("x", "missing"),
      }),
    ).toThrow(AgentOperationError);
  });

  it("refuses an invalid limit", () => {
    for (const limit of ["1", 0, 101, 1.5])
      expect(() => pageAgentEntries(entries, { context: "x", limit })).toThrow(
        AgentOperationError,
      );
  });

  it("returns no cursor for an empty page", () => {
    expect(pageAgentEntries([], { context: "x" }).nextCursor).toBeNull();
  });
});
