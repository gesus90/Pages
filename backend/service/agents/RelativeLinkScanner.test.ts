import { describe, expect, it } from "vitest";

import {
  isRelativeAssetLink,
  parseMarkdown,
  scanRelativeLinks,
  walkMarkdown,
} from "./RelativeLinkScanner";

describe("isRelativeAssetLink", () => {
  it.each(["", "https://x.test/a.png", "/a.png", "\\a", "#top", "?q=1"])(
    "rejects %j",
    (url) => {
      expect(isRelativeAssetLink(url, true)).toBe(false);
    },
  );

  it("accepts relative targets and keeps Markdown pages out of file links", () => {
    expect(isRelativeAssetLink("a/b.png", false)).toBe(true);
    expect(isRelativeAssetLink("a.md", false)).toBe(false);
    expect(isRelativeAssetLink("a.MD#x", false)).toBe(false);
    expect(isRelativeAssetLink("a.md", true)).toBe(true);
  });
});

describe("walkMarkdown", () => {
  it("visits parents before their children", () => {
    const types: string[] = [];
    walkMarkdown(parseMarkdown("*a*"), (node) => types.push(node.type));
    expect(types).toEqual(["root", "paragraph", "emphasis", "text"]);
  });
});

describe("scanRelativeLinks", () => {
  it("lists inline and reference links once per kind and target", () => {
    const content = [
      "![i](img.png) ![i](img.png) [f](doc.pdf) [p](page.md)",
      "[r][ref] ![s][pic] [u][missing] [web](https://x.test)",
      "",
      "[ref]: files/a.zip",
      "[ref]: ignored.zip",
      "[pic]: pic.png",
    ].join("\n");
    expect(scanRelativeLinks("n.md", content)).toEqual([
      { sourceKey: "n.md", url: "img.png", kind: "image" },
      { sourceKey: "n.md", url: "doc.pdf", kind: "file" },
      { sourceKey: "n.md", url: "files/a.zip", kind: "file" },
      { sourceKey: "n.md", url: "pic.png", kind: "image" },
    ]);
  });
});
