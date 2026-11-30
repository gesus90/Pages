import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { readWikiImportUpdate } from "./WikiImportUpdateReader";

const FINGERPRINT = "a".repeat(64);

function entry(sourceKey: string): Record<string, unknown> {
  return { sourceKey, expectedRevision: 1 };
}

function request(overrides: Record<string, unknown> = {}): unknown {
  return {
    operationId: "op",
    fingerprint: FINGERPRINT,
    projectId: "p1",
    parentId: null,
    manifest: {
      version: "1",
      index: [
        { sourceKey: "a.md", title: "A", titleSource: "h1" },
        { sourceKey: "b.md", title: "B", titleSource: "h1" },
      ],
      files: [
        { sourceKey: "a.md", content: "# A" },
        { sourceKey: "b.md", content: "# B" },
      ],
    },
    updates: [entry("b.md"), { ...entry("a.md"), overwrite: true }],
    ...overrides,
  };
}

function oversizedManifest(): Record<string, unknown> {
  const build = (padding: number): Record<string, unknown> => ({
    version: "1",
    index: [
      { sourceKey: "a.md", title: "A".repeat(padding), titleSource: "h1" },
    ],
    files: [{ sourceKey: "a.md", content: "# A" }],
  });
  const size = (padding: number): number =>
    Buffer.byteLength(
      JSON.stringify({
        operation: "wiki.import.plan",
        parameters: {
          projectId: "p1",
          parentId: null,
          manifest: build(padding),
        },
      }),
    );
  return build(PAGES_AGENT_LIMITS.requestBytes - size(0));
}

function code(input: unknown): unknown {
  try {
    readWikiImportUpdate(input);
  } catch (error: unknown) {
    return error instanceof AgentOperationError ? error.code : error;
  }
  return null;
}

describe("readWikiImportUpdate", () => {
  it("sorts the entries and defaults overwrite to false", () => {
    expect(readWikiImportUpdate(request()).updates).toEqual([
      { sourceKey: "a.md", expectedRevision: 1, overwrite: true },
      { sourceKey: "b.md", expectedRevision: 1, overwrite: false },
    ]);
  });

  it.each([
    ["a non-object request", 1],
    ["an unknown field", request({ extra: 1 })],
    ["a non-string operation identifier", request({ operationId: 1 })],
    ["a blank operation identifier", request({ operationId: " " })],
    [
      "an overlong operation identifier",
      request({ operationId: "x".repeat(201) }),
    ],
    ["a non-string fingerprint", request({ fingerprint: 1 })],
    ["a malformed fingerprint", request({ fingerprint: "zz" })],
    ["a non-array update list", request({ updates: {} })],
    ["no updates", request({ updates: [] })],
    ["a missing update", request({ updates: [entry("a.md")] })],
    [
      "an unknown update field",
      request({ updates: [{ ...entry("a.md"), x: 1 }, entry("b.md")] }),
    ],
    [
      "a non-string update key",
      request({
        updates: [{ sourceKey: 1, expectedRevision: 1 }, entry("b.md")],
      }),
    ],
    [
      "a zero revision",
      request({
        updates: [{ sourceKey: "a.md", expectedRevision: 0 }, entry("b.md")],
      }),
    ],
    [
      "a fractional revision",
      request({
        updates: [{ sourceKey: "a.md", expectedRevision: 1.5 }, entry("b.md")],
      }),
    ],
    [
      "a non-number revision",
      request({
        updates: [{ sourceKey: "a.md", expectedRevision: "1" }, entry("b.md")],
      }),
    ],
    [
      "a non-boolean overwrite",
      request({
        updates: [{ ...entry("a.md"), overwrite: "yes" }, entry("b.md")],
      }),
    ],
    ["a non-object update", request({ updates: [null, entry("b.md")] })],
    [
      "an unloaded source",
      request({ updates: [entry("a.md"), entry("q.md")] }),
    ],
    [
      "a duplicate source",
      request({ updates: [entry("a.md"), entry("a.md")] }),
    ],
  ])("rejects %s", (name, input) => {
    expect(code(input)).toBe("INVALID_REQUEST");
  });

  it("rejects an oversized request", () => {
    const manifest = oversizedManifest();
    const updates = [entry("a.md")];

    expect(code(request({ manifest, updates }))).toBe("PAYLOAD_TOO_LARGE");
  });
});
