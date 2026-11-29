import { describe, expect, it } from "vitest";

import { parseDesignThemeManifest } from "./DesignThemeManifest";

function valid(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: "sample",
    name: { de: "Beispiel", en: "Sample" },
    description: { de: "Beschreibung", en: "Description" },
    modes: ["light"],
    ...extra,
  };
}

function problems(content: unknown, directory = "sample"): readonly string[] {
  const result = parseDesignThemeManifest(content, directory);

  if ("manifest" in result) {
    throw new Error("expected problems");
  }

  return result.problems;
}

describe("parseDesignThemeManifest", () => {
  it("fills defaults of a minimal manifest", () => {
    expect(parseDesignThemeManifest(valid(), "sample")).toEqual({
      manifest: {
        id: "sample",
        name: { de: "Beispiel", en: "Sample" },
        description: { de: "Beschreibung", en: "Description" },
        modes: ["light"],
        colors: {},
        materials: {},
        preview: null,
      },
    });
  });

  it("keeps colors, materials and preview", () => {
    const result = parseDesignThemeManifest(
      valid({
        colors: { light: { primary: "#abc" } },
        materials: { radiusScale: 1 },
        preview: "preview.png",
      }),
      "sample",
    );

    expect(result).toMatchObject({
      manifest: {
        colors: { light: { primary: "#abc" } },
        materials: { radiusScale: 1 },
        preview: "preview.png",
      },
    });
  });

  it("names the location of schema problems", () => {
    expect(problems(valid({ colors: { light: { primary: "red" } } }))).toEqual([
      "colors.light.primary: must be a hexadecimal color such as #1a2b3c",
    ]);
  });

  it("reports an issue without a location by its message", () => {
    expect(problems("text")).toEqual([
      "Invalid input: expected object, received string",
    ]);
  });

  it("rejects repeated modes", () => {
    expect(problems(valid({ modes: ["light", "light"] }))).toEqual([
      "modes: must not repeat",
    ]);
  });

  it("rejects an identifier of the wrong shape", () => {
    expect(problems(valid({ id: "Bad_Id" }), "Bad_Id")).toEqual([
      "id: must be lower-case words joined by hyphens and begin with a letter",
    ]);
  });

  it("requires the identifier to equal the directory", () => {
    expect(problems(valid(), "other")).toEqual([
      'id: "sample" must equal the directory name "other"',
    ]);
  });

  it("rejects colors of a mode that is not listed", () => {
    expect(problems(valid({ colors: { dark: { primary: "#fff" } } }))).toEqual([
      "colors.dark: the mode is not listed in modes",
    ]);
  });
});
