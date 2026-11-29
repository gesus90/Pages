import { describe, expect, it } from "vitest";

import { toDesignThemeChoice } from "./DesignThemeChoice";
import {
  STANDARD_DESIGN_THEME,
  STANDARD_PREVIEW_PALETTES,
} from "./StandardDesignTheme";

describe("toDesignThemeChoice", () => {
  it("describes the Standard design with its own palettes", () => {
    expect(toDesignThemeChoice(STANDARD_DESIGN_THEME, null)).toEqual({
      id: "standard",
      name: STANDARD_DESIGN_THEME.name,
      description: STANDARD_DESIGN_THEME.description,
      modes: ["light", "dark"],
      preview: STANDARD_PREVIEW_PALETTES,
      previewImageUrl: null,
    });
  });

  it("completes a partial palette with the Standard colors", () => {
    const choice = toDesignThemeChoice(
      {
        ...STANDARD_DESIGN_THEME,
        id: "sample",
        modes: ["light"],
        colors: {
          light: { primary: "#112233", "muted-foreground": "#445566" },
        },
      },
      "/preview.png",
    );

    expect(choice.previewImageUrl).toBe("/preview.png");
    expect(Object.keys(choice.preview)).toEqual(["light"]);
    expect(choice.preview.light).toEqual({
      ...STANDARD_PREVIEW_PALETTES.light,
      primary: "#112233",
      mutedForeground: "#445566",
    });
  });
});
