import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { AGENT_IMPORT_LIMITS } from "@/definition/AgentImportManifest";

import { readWikiImportManifest } from "./WikiImportManifestReader";

function request(overrides: Record<string, unknown> = {}): unknown {
  return {
    projectId: "p1",
    parentId: null,
    manifest: {
      version: "1",
      index: [{ sourceKey: "a.md", title: "A", titleSource: "h1" }],
      files: [{ sourceKey: "a.md", content: "# A" }],
      ...overrides,
    },
  };
}

function code(input: unknown): unknown {
  try {
    readWikiImportManifest(input);
  } catch (error: unknown) {
    return error instanceof AgentOperationError ? error.code : error;
  }
  return null;
}

describe("readWikiImportManifest", () => {
  it("reads a valid manifest with explicit file titles and parent", () => {
    const parsed = readWikiImportManifest({
      projectId: "p1",
      parentId: "parent",
      manifest: {
        version: "1",
        index: [{ sourceKey: "a.md", title: "A", titleSource: "explicit" }],
        files: [{ sourceKey: "a.md", content: "x", title: "A" }],
      },
    });

    expect(parsed.parentId).toBe("parent");
    expect(parsed.manifest.files[0]?.title).toBe("A");
    expect(readWikiImportManifest(request()).manifest.files[0]).toEqual({
      sourceKey: "a.md",
      content: "# A",
    });
  });

  it.each([
    ["a non-object request", "x"],
    ["an array request", []],
    ["a null request", null],
    ["an unknown request field", { ...(request() as object), extra: 1 }],
    ["an unsupported version", request({ version: "2" })],
    ["a missing index array", request({ index: "no" })],
    ["an empty index", request({ index: [] })],
    ["a missing files array", request({ files: "no" })],
    [
      "an unknown title source",
      request({
        index: [{ sourceKey: "a.md", title: "A", titleSource: "x" }],
      }),
    ],
    [
      "a non-string title",
      request({
        index: [{ sourceKey: "a.md", title: 1, titleSource: "h1" }],
      }),
    ],
    [
      "a non-string content",
      request({ files: [{ sourceKey: "a", content: 1 }] }),
    ],
    [
      "a non-string file title",
      request({ files: [{ sourceKey: "a.md", content: "", title: 1 }] }),
    ],
  ])("rejects %s", (name, input) => {
    expect(code(input)).toBe("INVALID_REQUEST");
  });
});

describe("readWikiImportManifest limits", () => {
  it("rejects missing, blank and overlong identifiers", () => {
    const base = request() as { projectId: unknown; parentId: unknown };

    expect(code({ ...base, projectId: 1 })).toBe("INVALID_REQUEST");
    expect(code({ ...base, projectId: " " })).toBe("INVALID_REQUEST");
    expect(code({ ...base, parentId: "x".repeat(201) })).toBe(
      "INVALID_REQUEST",
    );
  });

  it("rejects exceeded limits", () => {
    const entry = { sourceKey: "a.md", title: "A", titleSource: "h1" };

    expect(
      code(
        request({
          index: Array(AGENT_IMPORT_LIMITS.indexEntries + 1).fill(entry),
        }),
      ),
    ).toBe("PAYLOAD_TOO_LARGE");
    expect(
      code(
        request({
          files: Array(AGENT_IMPORT_LIMITS.files + 1).fill({
            sourceKey: "a.md",
            content: "",
          }),
        }),
      ),
    ).toBe("PAYLOAD_TOO_LARGE");
    expect(
      code(
        request({
          files: [
            {
              sourceKey: "a.md",
              content: "x".repeat(AGENT_IMPORT_LIMITS.fileBytes + 1),
            },
          ],
        }),
      ),
    ).toBe("PAYLOAD_TOO_LARGE");
    expect(
      code(
        request({
          files: [
            { sourceKey: "a.md", content: "x".repeat(16_000) },
            { sourceKey: "b.md", content: "x".repeat(16_000) },
            { sourceKey: "c.md", content: "x".repeat(16_000) },
          ],
        }),
      ),
    ).toBe("PAYLOAD_TOO_LARGE");
    expect(
      code(
        request({
          files: [
            {
              sourceKey: "k".repeat(AGENT_IMPORT_LIMITS.pathBytes + 1),
              content: "",
            },
          ],
        }),
      ),
    ).toBe("PAYLOAD_TOO_LARGE");
  });

  it("rejects a request that exceeds the transport limit", () => {
    const index = Array.from({ length: 128 }, (unused, position) => ({
      sourceKey: `${"k".repeat(500)}${position}.md`,
      title: "T".repeat(500),
      titleSource: "h1",
    }));

    expect(code(request({ index }))).toBe("PAYLOAD_TOO_LARGE");
  });
});
