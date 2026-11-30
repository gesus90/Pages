import { describe, expect, it } from "vitest";

import {
  buildStructuredWiki,
  readStructuredAssetMap,
  structuredWikiApplyInput,
} from "./StructuredImportWiki";

import type { AgentStructuredManifest } from "@/definition/AgentStructuredImportManifest";

function manifestOf(
  sources: AgentStructuredManifest["sources"],
  wiki: AgentStructuredManifest["wiki"] = { project: "p", parentId: "root" },
): AgentStructuredManifest {
  return { version: "1", sources, links: [], assets: [], wiki };
}

describe("readStructuredAssetMap", () => {
  it("maps clean paths and reports unusable and duplicate ones", () => {
    const paths = [
      ["a/b.png", "1"],
      ["a/b.png", "2"],
      ["", "3"],
      ["a\\b", "4"],
      ["a/../b", "5"],
      ["a//b", "6"],
      ["a/./b", "7"],
      ["é.png", "8"],
    ];
    const result = readStructuredAssetMap({
      ...manifestOf([]),
      assets: paths.map(([path, assetId]) => ({ path, assetId })),
    });
    expect([...result.assets]).toEqual([["a/b.png", "1"]]);
    expect(result.errors.map((issue) => issue.reason)).toEqual([
      "duplicate_asset_path",
      "invalid_asset_path",
      "invalid_asset_path",
      "invalid_asset_path",
      "invalid_asset_path",
      "invalid_asset_path",
      "invalid_asset_path",
    ]);
    expect(result.errors[0]?.keys).toEqual(["asset:2"]);
  });
});

describe("buildStructuredWiki", () => {
  const projects = new Map([["p", "project-id"]]);

  it("returns null without wiki sources or wiki target", () => {
    expect(buildStructuredWiki(manifestOf([]), new Map(), projects)).toBeNull();
    const source = { kind: "wiki", key: "a.md", content: "# A" } as const;
    expect(
      buildStructuredWiki(manifestOf([source], null), new Map(), projects),
    ).toBeNull();
  });

  it("rewrites links, binds assets and reports shared assets", () => {
    const assets = new Map([
      ["img.png", "asset1"],
      ["own.png", "asset2"],
    ]);
    const result = buildStructuredWiki(
      manifestOf([
        { kind: "wiki", key: "a.md", content: "# A\n\n![x](img.png)\n" },
        { kind: "wiki", key: "b.md", content: "![x](img.png)", title: "B" },
        { kind: "wiki", key: "c.md", content: "# C" },
        { kind: "wiki", key: "d.md", content: "![x](own.png) [y](gone.png)" },
      ]),
      assets,
      projects,
    );
    expect(result?.projectKey).toBe("p");
    expect(result?.projectId).toBe("project-id");
    expect(result?.request.parentId).toBe("root");
    expect(result?.request.manifest.files[0]?.content).toContain(
      "/agent-assets/asset1",
    );
    expect(result?.request.manifest.files[1]).toMatchObject({ title: "B" });
    expect(result?.request.manifest.files[2]).not.toHaveProperty("title");
    expect(result?.bindings).toEqual([
      { sourceKey: "a.md", assetIds: ["asset1"] },
      { sourceKey: "b.md", assetIds: ["asset1"] },
      { sourceKey: "d.md", assetIds: ["asset2"] },
    ]);
    expect(result?.errors).toEqual([
      {
        code: "INVALID_REQUEST",
        reason: "asset_shared",
        keys: ["asset:asset1", "a.md", "b.md"],
      },
    ]);
  });

  it("uses an empty project ID for an unknown project", () => {
    const result = buildStructuredWiki(
      manifestOf([{ kind: "wiki", key: "a.md", content: "# A" }]),
      new Map(),
      new Map(),
    );
    expect(result?.projectId).toBe("");
    expect(result?.request.projectId).toBe("");
  });
});

describe("structuredWikiApplyInput", () => {
  it("builds the explicit apply input", () => {
    const pack = buildStructuredWiki(
      manifestOf([{ kind: "wiki", key: "a.md", content: "# A" }]),
      new Map(),
      new Map([["p", "pid"]]),
    );
    if (!pack) throw new Error("missing package");
    expect(structuredWikiApplyInput(pack, "fp")).toEqual({
      operationId: "structured",
      fingerprint: "fp",
      projectId: "pid",
      parentId: "root",
      manifest: pack.request.manifest,
      assets: [],
    });
  });
});
