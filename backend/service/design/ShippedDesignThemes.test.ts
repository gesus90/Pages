import { describe, expect, it } from "vitest";

import { ARCTIC_ICE_INSTALLED_THEME } from "./ArcticIceDesignTheme";
import {
  BOTANICAL_AUTH_CORNER,
  BOTANICAL_AUTH_LOWER_CORNER,
  BOTANICAL_NAVIGATION_TEXTURE,
} from "./JungleBotanicalArtwork";
import { JUNGLE_BOTANICAL_INSTALLED_THEME } from "./JungleBotanicalDesignTheme";
import { KOI_GARDEN_INSTALLED_THEME } from "./KoiGardenDesignTheme";
import { neuralCircuitTexture } from "./NeuralRgbArtwork";
import { NEURAL_RGB_INSTALLED_THEME } from "./NeuralRgbDesignTheme";

const THEMES = [
  ARCTIC_ICE_INSTALLED_THEME,
  JUNGLE_BOTANICAL_INSTALLED_THEME,
  KOI_GARDEN_INSTALLED_THEME,
  NEURAL_RGB_INSTALLED_THEME,
];

describe("shipped design themes", () => {
  it.each(THEMES)(
    "$manifest.id is built in with a stylesheet for both modes",
    (theme) => {
      expect(theme.previewImagePath).toBeNull();
      expect(theme.signature).toBe(theme.manifest.id);
      expect(theme.stylesheet).toContain(
        `:root[data-design-theme="${theme.manifest.id}"][data-theme="light"]`,
      );
      expect(theme.stylesheet).toContain(
        `:root[data-design-theme="${theme.manifest.id}"][data-theme="dark"]`,
      );
      expect(theme.stylesheet).toContain("--sidebar-texture");
    },
  );
});

describe("artwork", () => {
  it("builds self-contained SVG data URLs", () => {
    for (const texture of [
      BOTANICAL_NAVIGATION_TEXTURE,
      BOTANICAL_AUTH_CORNER,
      BOTANICAL_AUTH_LOWER_CORNER,
      neuralCircuitTexture(["#111111", "#222222", "#333333"]),
    ]) {
      expect(texture).toMatch(/^url\("data:image\/svg\+xml,/u);
    }
  });

  it("puts the given inks into the circuit texture", () => {
    const texture = decodeURIComponent(
      neuralCircuitTexture(["#111111", "#222222", "#333333"]),
    );

    expect(texture).toContain('stroke="#111111"');
    expect(texture).toContain('fill="#222222"');
    expect(texture).toContain('fill="#333333"');
  });
});
