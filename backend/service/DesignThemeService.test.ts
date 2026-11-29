import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";
import { STANDARD_DESIGN_THEME } from "@/backend/service/design/StandardDesignTheme";

import { DesignThemeService } from "./DesignThemeService";

import type { UserSettingsRepository } from "@/backend/database/repositories/UserSettingsRepository";
import type { InstalledDesignTheme } from "@/backend/service/design/DesignThemeLoader";
import type { DesignThemeRegistry } from "@/backend/service/design/DesignThemeRegistry";

let directory = "";

function theme(
  id: string,
  previewImagePath: string | null = null,
): InstalledDesignTheme {
  return {
    manifest: { ...STANDARD_DESIGN_THEME, id },
    stylesheet: `.${id}{}`,
    previewImagePath,
    signature: "s 1",
  };
}

function createService(
  themes: readonly InstalledDesignTheme[],
  chosenId: string | null,
): {
  service: DesignThemeService;
  settings: Record<"findDesignThemeId" | "upsertDesignTheme", Mock>;
} {
  const registry = {
    find: vi.fn((id: string) =>
      Promise.resolve(themes.find((t) => t.manifest.id === id) ?? null),
    ),
    list: vi.fn().mockResolvedValue({ themes, skipped: [{ name: "bad" }] }),
  };
  const settings = {
    findDesignThemeId: vi.fn().mockResolvedValue(chosenId),
    upsertDesignTheme: vi.fn().mockResolvedValue(undefined),
  };
  const service = new DesignThemeService(
    registry as unknown as DesignThemeRegistry,
    settings as unknown as UserSettingsRepository,
  );

  return { service, settings };
}

beforeEach(async () => {
  const root = pagesTempDirectory("design-theme-service-test");
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(path.join(root, "t-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("DesignThemeService", () => {
  it("applies the chosen theme", async () => {
    const { service } = createService([theme("sample")], "sample");

    await expect(service.getActiveTheme("u1")).resolves.toEqual({
      id: "sample",
      stylesheet: ".sample{}",
    });
  });

  it("falls back to the Standard design", async () => {
    await expect(
      createService([], null).service.getActiveTheme("u1"),
    ).resolves.toEqual({ id: "standard", stylesheet: null });
    await expect(
      createService([], "gone").service.getActiveTheme("u1"),
    ).resolves.toEqual({ id: "standard", stylesheet: null });
  });

  it("lists choices and shows skipped themes only on request", async () => {
    const { service } = createService(
      [theme("a", "/x/p.png"), theme("b")],
      "b",
    );

    const full = await service.getSelection("u1", { includeSkipped: true });
    const plain = await service.getSelection("u1", { includeSkipped: false });

    expect(full.selectedId).toBe("b");
    expect(full.skipped).toHaveLength(1);
    expect(plain.skipped).toEqual([]);
    expect(full.choices[0]?.previewImageUrl).toBe(
      "/design-themes/a/preview?v=s%201",
    );
    expect(full.choices[1]?.previewImageUrl).toBeNull();
  });

  it("selects the standard design for an unknown choice", async () => {
    const selection = await createService([], "gone").service.getSelection(
      "u1",
      { includeSkipped: false },
    );

    expect(selection.selectedId).toBe("standard");
  });

  it("stores only an installed theme", async () => {
    const { service, settings } = createService([theme("a")], null);

    await expect(service.select("u1", "a")).resolves.toBe("saved");
    await expect(service.select("u1", "zzz")).resolves.toBe("unknown");
    expect(settings.upsertDesignTheme).toHaveBeenCalledTimes(1);
  });

  it("reads a preview image", async () => {
    const file = path.join(directory, "p.PNG");
    await writeFile(file, "img");
    const { service } = createService([theme("a", file)], null);

    await expect(service.readPreviewImage("a")).resolves.toEqual({
      data: Buffer.from("img"),
      contentType: "image/png",
    });
  });

  it("returns null without theme, image, known type or file", async () => {
    const { service } = createService(
      [
        theme("none"),
        theme("odd", path.join(directory, "p.gif")),
        theme("missing", path.join(directory, "gone.png")),
      ],
      null,
    );

    await expect(service.readPreviewImage("unknown")).resolves.toBeNull();
    await expect(service.readPreviewImage("none")).resolves.toBeNull();
    await expect(service.readPreviewImage("odd")).resolves.toBeNull();
    await expect(service.readPreviewImage("missing")).resolves.toBeNull();
  });

  it("rethrows other read errors", async () => {
    const folder = path.join(directory, "d.png");
    await mkdir(folder);
    const { service } = createService([theme("dir", folder)], null);

    await expect(service.readPreviewImage("dir")).rejects.toThrow();
  });
});
