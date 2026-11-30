import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import {
  isAgentWikiFieldOperation,
  isAgentWikiPageOperation,
  normalizeRevision,
  readAgentWikiContentPatch,
  readAgentWikiCoverChange,
  readAgentWikiFieldChange,
  readAgentWikiMove,
  readAgentWikiPageRange,
  readAgentWikiPageRequest,
  readWikiPageReference,
} from "./AgentWikiFieldValidation";

function code(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error: unknown) {
    return error instanceof AgentOperationError ? error.code : "other";
  }
  return undefined;
}

const target = { operationId: "op", pageId: "page-1", expectedRevision: 2 };
const position = { line: 1, column: 1 };
const patch = {
  ...target,
  start: position,
  end: position,
  expectedText: "a",
  replacementText: "b",
};

describe("operation names", () => {
  it("recognizes field and page operations", () => {
    expect(isAgentWikiFieldOperation("wiki.page.setTitle")).toBe(true);
    expect(isAgentWikiFieldOperation(3)).toBe(false);
    expect(isAgentWikiPageOperation("wiki.page.setIcon")).toBe(true);
    expect(isAgentWikiPageOperation("wiki.page.patchContent")).toBe(true);
    expect(isAgentWikiPageOperation("wiki.page.setCover")).toBe(true);
    expect(isAgentWikiPageOperation("wiki.page.move")).toBe(true);
    expect(isAgentWikiPageOperation("other")).toBe(false);
  });
});

describe("readWikiPageReference", () => {
  it("accepts identifiers and addresses", () => {
    expect(readWikiPageReference("abc")).toBe("abc");
    expect(readWikiPageReference("https://x.test/wiki/abc")).toBe("abc");
  });

  it("rejects reserved paths and non-identifiers", () => {
    expect(code(() => readWikiPageReference("trash"))).toBe("INVALID_REQUEST");
    expect(code(() => readWikiPageReference(1))).toBe("INVALID_REQUEST");
  });
});

describe("readAgentWikiFieldChange", () => {
  it("reads title, icon and content values", () => {
    expect(
      readAgentWikiFieldChange("wiki.page.setTitle", { ...target, title: "T" }),
    ).toEqual({ ...target, field: "title", value: "T" });
    expect(
      readAgentWikiFieldChange("wiki.page.setIcon", { ...target, icon: null }),
    ).toMatchObject({ field: "icon", value: null });
    expect(
      readAgentWikiFieldChange("wiki.page.setIcon", { ...target, icon: "x" }),
    ).toMatchObject({ value: "x" });
    expect(
      readAgentWikiFieldChange("wiki.page.setContent", {
        ...target,
        content: "c",
      }),
    ).toMatchObject({ field: "content", value: "c" });
  });

  it("accepts the snake-case revision", () => {
    const { expectedRevision, ...rest } = target;
    expect(
      readAgentWikiFieldChange("wiki.page.setTitle", {
        ...rest,
        expected_revision: expectedRevision,
        title: "T",
      }),
    ).toMatchObject({ expectedRevision: 2 });
  });

  it("rejects malformed values", () => {
    expect(
      code(() =>
        readAgentWikiFieldChange("wiki.page.setIcon", { ...target, icon: 1 }),
      ),
    ).toBe("INVALID_REQUEST");
    expect(
      code(() =>
        readAgentWikiFieldChange("wiki.page.setTitle", { ...target, title: 1 }),
      ),
    ).toBe("INVALID_REQUEST");
    expect(
      code(() =>
        readAgentWikiFieldChange("wiki.page.setTitle", {
          ...target,
          expectedRevision: 0,
          title: "T",
        }),
      ),
    ).toBe("INVALID_REQUEST");
    expect(
      code(() =>
        readAgentWikiFieldChange("wiki.page.setTitle", {
          ...target,
          expectedRevision: 1.5,
          title: "T",
        }),
      ),
    ).toBe("INVALID_REQUEST");
    expect(
      code(() =>
        readAgentWikiFieldChange("wiki.page.setTitle", {
          ...target,
          expectedRevision: "1",
          title: "T",
        }),
      ),
    ).toBe("INVALID_REQUEST");
  });

  it("rejects content over the byte limit only", () => {
    const big = "a".repeat(PAGES_AGENT_LIMITS.wikiContentBytes + 1);
    expect(
      code(() =>
        readAgentWikiFieldChange("wiki.page.setContent", {
          ...target,
          content: big,
        }),
      ),
    ).toBe("PAYLOAD_TOO_LARGE");
    expect(
      code(() =>
        readAgentWikiFieldChange("wiki.page.setTitle", {
          ...target,
          title: big,
        }),
      ),
    ).toBeUndefined();
  });
});

describe("readAgentWikiCoverChange", () => {
  const base = { operationId: "op", pageId: "p" };

  it("reads null, preset and attachment covers", () => {
    expect(readAgentWikiCoverChange({ ...base, cover: null }).cover).toBeNull();
    expect(
      readAgentWikiCoverChange({
        ...base,
        cover: { kind: "preset", preset: "ocean" },
      }).cover,
    ).toEqual({ kind: "preset", preset: "ocean" });
    expect(
      readAgentWikiCoverChange({
        ...base,
        cover: { kind: "attachment", attachmentId: "a" },
      }).cover,
    ).toEqual({ kind: "attachment", attachmentId: "a" });
  });

  it("rejects unknown presets and kinds", () => {
    expect(
      code(() =>
        readAgentWikiCoverChange({
          ...base,
          cover: { kind: "preset", preset: "nope" },
        }),
      ),
    ).toBe("INVALID_REQUEST");
    expect(
      code(() => readAgentWikiCoverChange({ ...base, cover: { kind: "x" } })),
    ).toBe("INVALID_REQUEST");
  });
});

describe("readAgentWikiPageRange", () => {
  it("reads the page and range", () => {
    const result = readAgentWikiPageRange({
      pageId: "p",
      start: { line: 2 },
    });
    expect(result.pageId).toBe("p");
    expect(result.range.start).toEqual({ line: 2, column: 1 });
  });
});

describe("readAgentWikiContentPatch", () => {
  it("reads a patch", () => {
    expect(readAgentWikiContentPatch(patch)).toMatchObject({
      pageId: "page-1",
      includeAfter: false,
    });
  });
});

describe("readAgentWikiMove", () => {
  const move = { ...target, projectId: "pr", parentId: null, beforeId: "b" };

  it("reads a project move", () => {
    expect(readAgentWikiMove(move)).toEqual({
      ...target,
      projectId: "pr",
      parentId: null,
      beforeId: "b",
    });
  });

  it("reads a scoped move without project", () => {
    expect(
      readAgentWikiMove({
        ...move,
        projectId: null,
        scope: "private",
        parentId: "par",
      }),
    ).toMatchObject({ projectId: null, scope: "private", parentId: "par" });
  });

  it("rejects a project-less project scope and bad scopes", () => {
    expect(code(() => readAgentWikiMove({ ...move, projectId: null }))).toBe(
      "INVALID_REQUEST",
    );
    expect(
      code(() =>
        readAgentWikiMove({ ...move, projectId: null, scope: "project" }),
      ),
    ).toBe("INVALID_REQUEST");
    expect(code(() => readAgentWikiMove({ ...move, scope: "bad" }))).toBe(
      "INVALID_REQUEST",
    );
    expect(readAgentWikiMove({ ...move, scope: "instance" })).toMatchObject({
      scope: "instance",
    });
    expect(readAgentWikiMove({ ...move, scope: "project" })).toMatchObject({
      scope: "project",
    });
  });
});

describe("readAgentWikiPageRequest", () => {
  it("dispatches by operation", () => {
    expect(
      readAgentWikiPageRequest("wiki.page.setTitle", { ...target, title: "T" }),
    ).toMatchObject({ field: "title" });
    expect(
      readAgentWikiPageRequest("wiki.page.patchContent", patch),
    ).toMatchObject({ expectedText: "a" });
    expect(
      readAgentWikiPageRequest("wiki.page.setCover", {
        operationId: "o",
        pageId: "p",
        cover: null,
      }),
    ).toMatchObject({ cover: null });
    expect(
      readAgentWikiPageRequest("wiki.page.move", {
        ...target,
        projectId: "pr",
        parentId: null,
        beforeId: null,
      }),
    ).toMatchObject({ projectId: "pr" });
  });
});

describe("normalizeRevision", () => {
  it("passes through, renames and rejects both spellings", () => {
    const plain = { a: 1 };
    expect(normalizeRevision(plain)).toBe(plain);
    expect(normalizeRevision({ expected_revision: 3 })).toEqual({
      expectedRevision: 3,
    });
    expect(
      code(() =>
        normalizeRevision({ expected_revision: 3, expectedRevision: 3 }),
      ),
    ).toBe("INVALID_REQUEST");
  });
});
