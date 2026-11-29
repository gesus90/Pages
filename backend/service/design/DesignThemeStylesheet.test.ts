import { describe, expect, it } from "vitest";

import { buildDesignThemeStylesheet } from "./DesignThemeStylesheet";

import type { DesignThemeManifest } from "@/definition/DesignTheme";

function manifest(
  overrides: Partial<DesignThemeManifest>,
): DesignThemeManifest {
  return {
    id: "sample",
    name: { de: "Beispiel", en: "Sample" },
    description: { de: "Beschreibung", en: "Description" },
    modes: ["light", "dark"],
    colors: {},
    materials: {},
    preview: null,
    ...overrides,
  };
}

describe("buildDesignThemeStylesheet", () => {
  it("returns null for a theme that overrides nothing", () => {
    expect(buildDesignThemeStylesheet(manifest({}))).toBeNull();
  });

  it("writes material and palette rules for each mode", () => {
    const css = buildDesignThemeStylesheet(
      manifest({
        materials: { shadowStrength: 2, shadowEdgeAlpha: 40 },
        colors: { light: { primary: "#112233" } },
      }),
    );

    expect(css).toContain(
      ':root[data-design-theme="sample"] {\n  --shadow-strength: 2;\n  --shadow-edge-alpha: 40%;\n}',
    );
    expect(css).toContain(
      ':root[data-design-theme="sample"][data-theme="light"] {\n  --color-primary: #112233;\n}',
    );
    expect(css).toContain(
      '@media not (prefers-color-scheme: dark) {\n:root[data-design-theme="sample"][data-theme="system"]',
    );
    expect(css).not.toContain('[data-theme="dark"]');
    expect(css?.endsWith("\n")).toBe(true);
  });

  it("writes only the declared material and appends shipped declarations", () => {
    const css = buildDesignThemeStylesheet(
      manifest({ materials: { shadowStrength: 1 } }),
      { dark: ["--extra: 1;"] },
    );

    expect(css).toContain("--shadow-strength: 1;");
    expect(css).not.toContain("--shadow-edge-alpha");
    expect(css).toContain('[data-theme="dark"] {\n  --extra: 1;\n}');
    expect(css).toContain("@media (prefers-color-scheme: dark)");
  });

  it("writes only shadow edge alpha when strength is unset", () => {
    const css = buildDesignThemeStylesheet(
      manifest({ materials: { shadowEdgeAlpha: 5 }, modes: ["light"] }),
    );

    expect(css).toContain("--shadow-edge-alpha: 5%;");
    expect(css).not.toContain("--shadow-strength");
  });
});
