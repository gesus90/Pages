import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logDiagnostic } from "@/backend/logging/Logger";
import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { DesignThemeRegistry } from "./DesignThemeRegistry";

vi.mock("@/backend/logging/Logger", () => ({ logDiagnostic: vi.fn() }));

let directory = "";

beforeEach(async () => {
  vi.mocked(logDiagnostic).mockClear();

  const root = pagesTempDirectory("design-registry-tests");

  await mkdir(root, { recursive: true });
  directory = await mkdtemp(path.join(root, "case-"));
});

afterEach(async () => {
  await chmod(directory, 0o700);
  await rm(directory, { recursive: true, force: true });
});

function manifestText(id: string, extra: object = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    id,
    name: { de: "A", en: "A" },
    description: { de: "B", en: "B" },
    modes: ["light"],
    ...extra,
  });
}

async function install(id: string, content = manifestText(id)): Promise<void> {
  await mkdir(path.join(directory, id), { recursive: true });
  await writeFile(path.join(directory, id, "theme.json"), content);
}

const SHIPPED = [
  "standard",
  "arctic-ice",
  "jungle-botanical",
  "neural-rgb",
  "koi-garden",
];

describe("DesignThemeRegistry.list", () => {
  it("offers only the shipped designs when the directory is missing", async () => {
    const catalog = await new DesignThemeRegistry(
      path.join(directory, "none"),
    ).list();

    expect(catalog.themes.map((theme) => theme.manifest.id)).toEqual(SHIPPED);
    expect(catalog.skipped).toEqual([]);
  });

  it("lists installed themes and skips unusable directories", async () => {
    await install("beta");
    await install("alpha");
    await install("standard");
    await install("Bad_Name");
    await mkdir(path.join(directory, "empty"));
    await mkdir(path.join(directory, ".hidden"));
    await writeFile(path.join(directory, "file.txt"), "x");
    await mkdir(path.join(directory, "outside", "linked"), { recursive: true });
    await writeFile(
      path.join(directory, "outside", "linked", "theme.json"),
      manifestText("linked"),
    );
    await symlink(
      path.join(directory, "outside", "linked"),
      path.join(directory, "linked"),
    );
    await symlink(path.join(directory, "file.txt"), path.join(directory, "fl"));
    await symlink(path.join(directory, "gone"), path.join(directory, "dead"));

    const registry = new DesignThemeRegistry(directory);
    const catalog = await registry.list();

    expect(catalog.themes.map((theme) => theme.manifest.id)).toEqual([
      ...SHIPPED,
      "alpha",
      "beta",
      "linked",
    ]);
    expect(catalog.skipped.map((entry) => entry.directory)).toEqual([
      "Bad_Name",
      "empty",
      "outside",
      "standard",
    ]);
    expect(logDiagnostic).toHaveBeenCalledTimes(4);

    await registry.list();

    expect(logDiagnostic).toHaveBeenCalledTimes(4);
  });

  it("forgets removed themes and their reported problems", async () => {
    await install("alpha");
    await install("broken", "{");

    const registry = new DesignThemeRegistry(directory);

    await registry.list();
    await rm(path.join(directory, "alpha"), { recursive: true });
    await rm(path.join(directory, "broken"), { recursive: true });

    const catalog = await registry.list();

    expect(catalog.themes).toHaveLength(SHIPPED.length);
    expect(catalog.skipped).toEqual([]);
    expect(await registry.find("alpha")).toBeNull();
  });
});

describe("DesignThemeRegistry caching and read errors", () => {
  it("serves the cache until a file changes", async () => {
    await install("alpha", manifestText("alpha", { preview: "p.png" }));
    await writeFile(path.join(directory, "alpha", "p.png"), "1");

    const registry = new DesignThemeRegistry(directory);
    const first = await registry.find("alpha");

    expect(await registry.find("alpha")).toBe(first);

    await utimes(path.join(directory, "alpha", "p.png"), 1, 1);

    const second = await registry.find("alpha");

    expect(second).not.toBe(first);
    expect(second?.manifest.id).toBe("alpha");

    await rm(path.join(directory, "alpha", "p.png"));
    await writeFile(
      path.join(directory, "alpha", "theme.json"),
      manifestText("alpha"),
    );

    expect((await registry.find("alpha"))?.previewImagePath).toBeNull();
  });

  it("reloads a theme without preview after an edit and after removal", async () => {
    await install("alpha");

    const registry = new DesignThemeRegistry(directory);
    const first = await registry.find("alpha");

    await writeFile(
      path.join(directory, "alpha", "theme.json"),
      manifestText("alpha", { modes: ["light", "dark"] }),
    );

    const second = await registry.find("alpha");

    expect(second?.manifest.modes).toEqual(["light", "dark"]);
    expect(second).not.toBe(first);

    await rm(path.join(directory, "alpha", "theme.json"));

    expect(await registry.find("alpha")).toBeNull();
    expect(logDiagnostic).not.toHaveBeenCalled();
  });

  it("logs and skips when the directory cannot be read", async () => {
    await install("alpha");
    await chmod(directory, 0o000);

    if (process.getuid?.() === 0) {
      return;
    }

    const catalog = await new DesignThemeRegistry(directory).list();

    expect(catalog.themes).toHaveLength(SHIPPED.length);
    expect(logDiagnostic).toHaveBeenCalledWith(
      "DesignThemeRegistry",
      "error",
      expect.stringContaining("EACCES"),
      expect.any(Error),
    );
  });

  it("skips a theme whose files cannot be read", async () => {
    await install("alpha");
    await chmod(path.join(directory, "alpha"), 0o000);

    if (process.getuid?.() === 0) {
      return;
    }

    const catalog = await new DesignThemeRegistry(directory).list();

    expect(catalog.skipped).toEqual([
      { directory: "alpha", reason: "the theme could not be read (EACCES)" },
    ]);
    await chmod(path.join(directory, "alpha"), 0o700);
  });
});

describe("DesignThemeRegistry.find", () => {
  it("finds shipped themes and refuses invalid identifiers", async () => {
    const registry = new DesignThemeRegistry(path.join(directory, "none"));

    expect((await registry.find("koi-garden"))?.manifest.id).toBe("koi-garden");
    expect(await registry.find("../etc")).toBeNull();
    expect(await registry.find("unknown")).toBeNull();
  });

  it("reports an invalid manifest once", async () => {
    await install("alpha", "{");

    const registry = new DesignThemeRegistry(directory);

    expect(await registry.find("alpha")).toBeNull();
    expect(await registry.find("alpha")).toBeNull();
    expect(logDiagnostic).toHaveBeenCalledTimes(1);
    expect(logDiagnostic).toHaveBeenCalledWith(
      "DesignThemeRegistry",
      "warn",
      expect.stringContaining('"alpha" was skipped'),
    );
  });
});
