import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import {
  describeFileError,
  loadDesignTheme,
  statIfPresent,
  themeSignature,
} from "./DesignThemeLoader";

let directory = "";

beforeEach(async () => {
  const root = pagesTempDirectory("design-loader-tests");

  await mkdir(root, { recursive: true });
  directory = await mkdtemp(path.join(root, "case-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function writeTheme(
  id: string,
  manifest: unknown,
  rawContent?: string,
): Promise<void> {
  await mkdir(path.join(directory, id), { recursive: true });
  await writeFile(
    path.join(directory, id, "theme.json"),
    rawContent ?? JSON.stringify(manifest),
  );
}

function manifestFor(id: string, extra: object = {}): object {
  return {
    schemaVersion: 1,
    id,
    name: { de: "A", en: "A" },
    description: { de: "B", en: "B" },
    modes: ["light"],
    ...extra,
  };
}

describe("statIfPresent", () => {
  it("returns stats, null for missing paths and rethrows other errors", async () => {
    await writeFile(path.join(directory, "file"), "x");

    expect((await statIfPresent(directory))?.isDirectory()).toBe(true);
    expect(await statIfPresent(path.join(directory, "none"))).toBeNull();
    expect(
      await statIfPresent(path.join(directory, "file", "child")),
    ).toBeNull();
  });

  it("rethrows an error that carries another code", async () => {
    await symlink("loop", path.join(directory, "loop"));

    await expect(statIfPresent(path.join(directory, "loop"))).rejects.toThrow();
  });

  it("rethrows an error that has no code", async () => {
    await expect(statIfPresent(123 as unknown as string)).rejects.toThrow();
  });
});

describe("describeFileError", () => {
  it("names the code or falls back", () => {
    expect(
      describeFileError(Object.assign(new Error("x"), { code: "EACCES" })),
    ).toBe("EACCES");
    expect(describeFileError(Object.assign(new Error("x"), { code: 3 }))).toBe(
      "unknown error",
    );
    expect(describeFileError(new Error("x"))).toBe("unknown error");
    expect(describeFileError("text")).toBe("unknown error");
  });
});

describe("themeSignature", () => {
  it("includes the preview only when there is one", async () => {
    await writeFile(path.join(directory, "a"), "12");
    await writeFile(path.join(directory, "b"), "1234");

    const manifest = await stat(path.join(directory, "a"));
    const preview = await stat(path.join(directory, "b"));
    const first = `${manifest.mtimeMs}:2`;

    expect(themeSignature(manifest, null)).toBe(first);
    expect(themeSignature(manifest, preview)).toBe(
      `${first}|${preview.mtimeMs}:4`,
    );
  });
});

describe("loadDesignTheme", () => {
  it("reports a missing manifest", async () => {
    expect(await loadDesignTheme(directory, "none")).toEqual({
      isManifestMissing: true,
      problems: ["theme.json is missing"],
    });
  });

  it("refuses a manifest that is not a file", async () => {
    await mkdir(path.join(directory, "sample", "theme.json"), {
      recursive: true,
    });

    expect(await loadDesignTheme(directory, "sample")).toEqual({
      problems: ["theme.json is not a file"],
    });
  });

  it("refuses an oversized manifest", async () => {
    await writeTheme("sample", null, " ".repeat(64 * 1024 + 1));

    expect(await loadDesignTheme(directory, "sample")).toEqual({
      problems: ["theme.json is larger than 65536 bytes"],
    });
  });

  it("refuses invalid JSON", async () => {
    await writeTheme("sample", null, "{");

    const result = await loadDesignTheme(directory, "sample");

    expect(result).toMatchObject({
      problems: [expect.stringMatching(/^theme\.json is not valid JSON \(/u)],
    });
  });

  it("rethrows an unreadable manifest", async () => {
    await mkdir(path.join(directory, "sample"), { recursive: true });
    await writeFile(path.join(directory, "sample", "theme.json"), "{}", {
      mode: 0o000,
    });

    if (process.getuid?.() === 0) {
      return;
    }

    await expect(loadDesignTheme(directory, "sample")).rejects.toThrow();
  });

  it("returns the problems of an invalid manifest", async () => {
    await writeTheme("sample", manifestFor("other"));

    expect(await loadDesignTheme(directory, "sample")).toEqual({
      problems: ['id: "other" must equal the directory name "sample"'],
    });
  });

  it("loads a theme without preview", async () => {
    await writeTheme(
      "sample",
      manifestFor("sample", { colors: { light: { primary: "#fff" } } }),
    );

    const result = await loadDesignTheme(directory, "sample");

    expect(result).toMatchObject({
      theme: { previewImagePath: null, manifest: { id: "sample" } },
    });
    expect("theme" in result && result.theme.stylesheet).toContain(
      "--color-primary: #fff;",
    );
  });

  it("loads a theme with preview and signs both files", async () => {
    await writeTheme("sample", manifestFor("sample", { preview: "p.png" }));
    await writeFile(path.join(directory, "sample", "p.png"), "png");

    const result = await loadDesignTheme(directory, "sample");

    expect(result).toMatchObject({
      theme: {
        previewImagePath: path.join(directory, "sample", "p.png"),
        stylesheet: null,
      },
    });
    expect("theme" in result && result.theme.signature).toContain("|");
  });

  it("refuses a missing or non-file preview", async () => {
    await writeTheme("sample", manifestFor("sample", { preview: "p.png" }));

    const expected = {
      problems: ['preview: the file "p.png" does not exist'],
    };

    expect(await loadDesignTheme(directory, "sample")).toEqual(expected);

    await mkdir(path.join(directory, "sample", "p.png"));

    expect(await loadDesignTheme(directory, "sample")).toEqual(expected);
  });

  it("refuses an oversized preview", async () => {
    await writeTheme("sample", manifestFor("sample", { preview: "p.png" }));
    await writeFile(
      path.join(directory, "sample", "p.png"),
      Buffer.alloc(1024 * 1024 + 1),
    );

    expect(await loadDesignTheme(directory, "sample")).toEqual({
      problems: ['preview: "p.png" is larger than 1048576 bytes'],
    });
  });
});
