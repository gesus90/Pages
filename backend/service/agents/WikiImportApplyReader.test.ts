import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { readWikiImportApply } from "./WikiImportApplyReader";

const FINGERPRINT = "a".repeat(64);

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
    readWikiImportApply(input);
  } catch (error: unknown) {
    return error instanceof AgentOperationError ? error.code : error;
  }
  return null;
}

describe("readWikiImportApply", () => {
  it("reads a request without assets", () => {
    expect(readWikiImportApply(request()).assets).toEqual([]);
  });

  it("sorts bindings and their asset identifiers", () => {
    const parsed = readWikiImportApply(
      request({
        assets: [
          { sourceKey: "b.md", assetIds: ["z", "y"] },
          { sourceKey: "a.md", assetIds: [] },
        ],
      }),
    );

    expect(parsed.assets).toEqual([
      { sourceKey: "a.md", assetIds: [] },
      { sourceKey: "b.md", assetIds: ["y", "z"] },
    ]);
  });

  it.each([
    ["a non-object request", "x"],
    ["an unknown field", request({ extra: 1 })],
    ["a missing operation identifier", request({ operationId: 1 })],
    ["a blank operation identifier", request({ operationId: " " })],
    [
      "an overlong operation identifier",
      request({ operationId: "x".repeat(201) }),
    ],
    ["a non-string fingerprint", request({ fingerprint: 1 })],
    ["a malformed fingerprint", request({ fingerprint: "abc" })],
    ["a non-array asset list", request({ assets: "no" })],
    [
      "too many bindings",
      request({
        assets: [
          { sourceKey: "a.md", assetIds: [] },
          { sourceKey: "b.md", assetIds: [] },
          { sourceKey: "c.md", assetIds: [] },
        ],
      }),
    ],
    [
      "an unknown binding field",
      request({ assets: [{ sourceKey: "a.md", assetIds: [], x: 1 }] }),
    ],
    [
      "a non-string binding key",
      request({ assets: [{ sourceKey: 1, assetIds: [] }] }),
    ],
    ["a non-object binding", request({ assets: [null] })],
    [
      "invalid asset identifiers",
      request({ assets: [{ sourceKey: "a.md", assetIds: "x" }] }),
    ],
    [
      "a duplicate binding",
      request({
        assets: [
          { sourceKey: "a.md", assetIds: [] },
          { sourceKey: "a.md", assetIds: [] },
        ],
      }),
    ],
    [
      "a binding to an unloaded source",
      request({ assets: [{ sourceKey: "q.md", assetIds: [] }] }),
    ],
  ])("rejects %s", (name, input) => {
    expect(code(input)).toBe("INVALID_REQUEST");
  });

  it("rejects an oversized request", () => {
    const manifest = oversizedManifest();
    const assets = [{ sourceKey: "a.md", assetIds: ["asset-1", "asset-2"] }];

    expect(code(request({ manifest, assets }))).toBe("PAYLOAD_TOO_LARGE");
  });
});
