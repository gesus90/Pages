import { describe, expect, it } from "vitest";

import { readImportTitle } from "./ImportMarkdownTitle";

describe("readImportTitle", () => {
  it("prefers the explicit title and normalizes its spaces", () => {
    expect(
      readImportTitle({
        sourceKey: "a/b.md",
        content: "# Heading",
        title: "  My   Title ",
      }),
    ).toEqual({
      sourceKey: "a/b.md",
      title: "My Title",
      titleSource: "explicit",
    });
  });

  it("reads the first top-level heading with inline content", () => {
    const content = [
      "## Second level",
      "A `code` ![logo](x.png) **bold**  ",
      "b",
      "===",
      "# Later",
    ].join("\n");
    expect(readImportTitle({ sourceKey: "k.md", content })).toEqual({
      sourceKey: "k.md",
      title: "A code logo bold b",
      titleSource: "h1",
    });
  });

  it("uses an empty text for nodes without text and for images without alt", () => {
    const content = "# ![](x.png) ![][r] Title\n\n[r]: y.png";
    expect(readImportTitle({ sourceKey: "k.md", content }).title).toBe("Title");
    expect(
      readImportTitle({ sourceKey: "k.md", content: "# <b>x</b>" }).title,
    ).toBe("x");
  });

  it("falls back to the file name without the Markdown extension", () => {
    expect(
      readImportTitle({ sourceKey: "docs/Guide.MD", content: "text" }),
    ).toEqual({
      sourceKey: "docs/Guide.MD",
      title: "Guide",
      titleSource: "filename",
    });
    expect(
      readImportTitle({ sourceKey: "plain", content: "## only h2" }).title,
    ).toBe("plain");
  });
});
