import { describe, expect, it } from "vitest";

import {
  wikiImportOperationFingerprint,
  wikiImportPackage,
  wikiImportSourceFingerprint,
  wikiImportSourceKey,
} from "./WikiImportPackage";

import type { AgentImportApplyInput } from "@/definition/AgentImportApply";
import type { WikiImportSource } from "./WikiImportPackage";
import type {
  AgentImportPage,
  AgentImportPlan,
} from "@/definition/AgentImportManifest";

function page(key: string, sourceKeys: string[], title = key): AgentImportPage {
  return {
    key,
    title,
    titleSource: "filename",
    sourceKeys,
    isDirectory: sourceKeys.length === 0,
    contentBytes: 0,
    level: 1,
    action: "create",
  };
}

const INPUT: AgentImportApplyInput = {
  projectId: "p1",
  parentId: null,
  operationId: "op",
  fingerprint: "f".repeat(64),
  manifest: {
    version: "1",
    index: [],
    files: [
      { sourceKey: "docs/a.md", content: "A" },
      { sourceKey: "z.md", content: "Z" },
      { sourceKey: "loose.md", content: "L" },
    ],
  },
  assets: [{ sourceKey: "docs/a.md", assetIds: ["asset"] }],
};

const BARE_SOURCE: WikiImportSource = {
  sourceKey: "none.md",
  targetKey: "file:none.md",
  ordinal: 0,
  page: null,
};

const PLAN = {
  pages: [
    page("directory:docs", [], "docs"),
    page("directory:empty", [], "empty"),
    page("file:docs/a.md", ["docs/a.md", "docs/other.md"]),
    page("file:z.md", ["z.md"]),
    page("file:skipped.md", ["skipped.md"]),
  ],
  edges: [
    {
      childKey: "file:docs/a.md",
      parent: { kind: "planned", key: "directory:docs" },
    },
    {
      childKey: "directory:docs",
      parent: { kind: "planned", key: "directory:missing" },
    },
    { childKey: "file:z.md", parent: { kind: "existing", pageId: null } },
  ],
} as unknown as AgentImportPlan;

describe("wikiImportSourceKey", () => {
  it("prefers the first source key and falls back to the page key", () => {
    expect(wikiImportSourceKey(page("k", ["s.md"]))).toBe("s.md");
    expect(wikiImportSourceKey(page("k", []))).toBe("k");
  });
});

describe("wikiImportOperationFingerprint", () => {
  it("binds the assets", () => {
    const first = wikiImportOperationFingerprint(INPUT);

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(wikiImportOperationFingerprint({ ...INPUT, assets: [] })).not.toBe(
      first,
    );
  });
});

describe("wikiImportSourceFingerprint", () => {
  const parent = { kind: "existing", pageId: null } as const;

  it("depends on content and attachments", () => {
    const source =
      wikiImportPackage(INPUT, PLAN).find(
        (entry) => entry.sourceKey === "docs/a.md",
      ) ?? BARE_SOURCE;
    const bound = wikiImportSourceFingerprint(INPUT, source, parent);

    expect(bound).not.toBe(
      wikiImportSourceFingerprint({ ...INPUT, assets: [] }, source, parent),
    );
  });

  it("uses empty defaults for a source without file and without assets", () => {
    expect(wikiImportSourceFingerprint(INPUT, BARE_SOURCE, parent)).toMatch(
      /^[a-f0-9]{64}$/,
    );
  });
});

describe("wikiImportPackage", () => {
  it("selects loaded sources, empty ancestors and unplanned files", () => {
    const sources = wikiImportPackage(INPUT, PLAN);

    expect(sources.map((source) => source.sourceKey)).toEqual([
      "directory:docs",
      "docs/a.md",
      "z.md",
      "loose.md",
    ]);
    expect(sources.map((source) => source.ordinal)).toEqual([0, 1, 2, 3]);
    expect(sources[0]?.targetKey).toBe("directory:docs");
    expect(sources[3]).toMatchObject({
      targetKey: "file:loose.md",
      page: null,
    });
  });

  it("does not repeat a source key that an earlier page already holds", () => {
    const duplicate = {
      ...PLAN,
      pages: [...PLAN.pages, page("file:again.md", ["z.md"])],
    } as unknown as AgentImportPlan;

    const keys = wikiImportPackage(INPUT, duplicate).map(
      (source) => source.sourceKey,
    );

    expect(keys.filter((key) => key === "z.md")).toHaveLength(1);
  });
});
