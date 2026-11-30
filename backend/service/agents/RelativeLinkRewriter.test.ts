import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as scanner from "./RelativeLinkScanner";
import {
  assetLink,
  resolveAssetPath,
  rewriteRelativeLinks,
} from "./RelativeLinkRewriter";

import type { Root } from "mdast";

type RelativeLinkScanner = typeof scanner;

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const behavior = vi.hoisted(() => ({
  stripPositions: false,
  skewDefinitions: false,
}));

vi.mock("./RelativeLinkScanner", async (importOriginal) => {
  const original = await importOriginal<RelativeLinkScanner>();
  return {
    ...original,
    parseMarkdown: (content: string): Root => {
      const tree = original.parseMarkdown(content);
      if (behavior.stripPositions)
        original.walkMarkdown(tree, (node) => {
          delete node.position;
        });
      if (behavior.skewDefinitions)
        original.walkMarkdown(tree, (node) => {
          if (node.type === "definition" && node.position)
            node.position.start.offset = (node.position.start.offset ?? 0) + 1;
        });
      return tree;
    },
  };
});

const ASSETS = new Map([
  ["docs/a.png", "A1"],
  ["b.pdf", "B1"],
]);

beforeEach(() => {
  behavior.stripPositions = false;
  behavior.skewDefinitions = false;
});

describe("assetLink", () => {
  it("builds the authenticated address", () => {
    expect(assetLink("x")).toBe("/agent-assets/x");
  });
});

describe("resolveAssetPath", () => {
  it("resolves against the source folder and keeps the suffix", () => {
    expect(resolveAssetPath("docs/n.md", "./../b.pdf?x#y")).toEqual({
      path: "b.pdf",
      suffix: "?x#y",
    });
    expect(resolveAssetPath("n.md", "a//b%20c.png")).toEqual({
      path: "a/b c.png",
      suffix: "",
    });
  });

  it("rejects escapes, bad encodings, control characters and empty paths", () => {
    expect(resolveAssetPath("n.md", "../a.png")).toBeNull();
    expect(resolveAssetPath("n.md", "%E0%A4%A")).toBeNull();
    expect(resolveAssetPath("n.md", "a%5Cb")).toBeNull();
    expect(resolveAssetPath("n.md", "a%00")).toBeNull();
    expect(resolveAssetPath("n.md", "./")).toBeNull();
  });
});

describe("rewriteRelativeLinks", () => {
  it("rewrites inline links, images, wrapped targets and keeps titles", () => {
    const content =
      '![i](a.png "t") [f](<../b.pdf#p>) [g]( ../b.pdf ) [m](x.md) `[c](a.png)`';
    const result = rewriteRelativeLinks("docs/n.md", content, ASSETS);
    expect(result.content).toBe(
      '![i](/agent-assets/A1 "t") [f](</agent-assets/B1#p>) [g]( /agent-assets/B1 ) [m](x.md) `[c](a.png)`',
    );
    expect(result.links.map((link) => link.assetId)).toEqual([
      "A1",
      "B1",
      "B1",
    ]);
  });

  it("reports outside_root, no_asset and unsupported syntax", () => {
    const content = [
      "[o](../../x.png)",
      "[n](none.png)",
      "[amp](docs/a&amp;.png)",
      "[deep](b.pdf(a(b)))",
    ].join(" ");
    const assets = new Map([
      ["docs/a&.png", "A1"],
      ["b.pdf(a(b))", "B1"],
    ]);
    const result = rewriteRelativeLinks("n.md", content, assets);
    expect(result.content).toBe(content);
    expect(result.links.map((link) => link.reason)).toEqual([
      "outside_root",
      "no_asset",
      "unsupported_syntax",
      "unsupported_syntax",
    ]);
  });

  it("flags destinations that differ from the parsed address", () => {
    const content = "[a](docs/a&#46;png) [b](docs/a\\.png)";
    const assets = new Map([["docs/a.png", "A1"]]);
    const result = rewriteRelativeLinks("n.md", content, assets);
    expect(result.content).toBe(content);
    expect(result.links.map((link) => link.reason)).toEqual([
      "unsupported_syntax",
    ]);
  });

  it("rewrites reference definitions and only the first definition in use", () => {
    const content = [
      "[l][r] ![p][q]",
      "",
      "[r]: b.pdf",
      "[r]: other.pdf",
      '[q]: <docs/a.png> "t"',
      "[spare]: b.pdf",
    ].join("\n");
    const result = rewriteRelativeLinks("n.md", content, ASSETS);
    expect(result.content).toBe(
      [
        "[l][r] ![p][q]",
        "",
        "[r]: /agent-assets/B1",
        "[r]: other.pdf",
        '[q]: </agent-assets/A1> "t"',
        "[spare]: b.pdf",
      ].join("\n"),
    );
    expect(result.links.map((link) => link.kind)).toEqual(["file", "image"]);
  });

  it("keeps offsets right behind a byte order mark", () => {
    const result = rewriteRelativeLinks("n.md", "﻿[f](b.pdf)", ASSETS);
    expect(result.content).toBe("﻿[f](/agent-assets/B1)");
  });

  it("reports unsupported syntax when no destination can be located", () => {
    const result = rewriteRelativeLinks("n.md", "[f](b.pdf)", ASSETS);
    expect(result.links[0]?.assetId).toBe("B1");
    behavior.stripPositions = true;
    const stripped = rewriteRelativeLinks("n.md", "[f](b.pdf)", ASSETS);
    expect(stripped.content).toBe("[f](b.pdf)");
    expect(stripped.links[0]?.reason).toBe("unsupported_syntax");
  });

  it("reports unsupported syntax when a definition's raw text does not match", () => {
    behavior.skewDefinitions = true;
    const result = rewriteRelativeLinks("n.md", "[l][r]\n\n[r]: b.pdf", ASSETS);
    expect(result.content).toBe("[l][r]\n\n[r]: b.pdf");
    expect(result.links[0]?.reason).toBe("unsupported_syntax");
  });
});
