import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import {
  WebPackageError,
  fileChecksum,
  inspectWebPackage,
} from "./ConversationWebPackageFiles";

const WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 1, 2]);
const PCK = Buffer.from("GDPC data");
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("png"),
]);
const SCRIPT = Buffer.from("console.log(1)");

let directory = "";

beforeEach(async () => {
  const root = pagesTempDirectory("conversation-web-package-tests");
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(path.join(root, "case-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

interface Listed {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

function listed(name: string, bytes: Buffer): Listed {
  return { path: name, sizeBytes: bytes.length, sha256: digest(bytes) };
}

function manifestOf(
  files: readonly Listed[],
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    format: "pages-web-package",
    version: 1,
    engine: { name: "godot", version: "4.3" },
    renderer: "compatibility",
    threads: false,
    executable: "game",
    files,
    ...extra,
  });
}

async function writePackage(
  options: { readonly poster?: boolean; readonly manifest?: string } = {},
): Promise<string> {
  await writeFile(path.join(directory, "game.js"), SCRIPT);
  await writeFile(path.join(directory, "game.wasm"), WASM);
  await writeFile(path.join(directory, "game.pck"), PCK);
  await writeFile(path.join(directory, "poster.png"), PNG);
  const files = [
    listed("game.js", SCRIPT),
    listed("game.wasm", WASM),
    listed("game.pck", PCK),
    ...(options.poster ? [listed("poster.png", PNG)] : []),
  ];
  const manifestPath = path.join(directory, "pages-web-export.json");
  await writeFile(
    manifestPath,
    options.manifest ??
      manifestOf(files, options.poster ? { poster: "poster.png" } : {}),
  );
  return manifestPath;
}

it("accepts a package and lists its files", async () => {
  const result = await inspectWebPackage(await writePackage({ poster: true }));
  if (typeof result === "string") throw new Error(result);
  expect(result.files.map((file) => [file.path, file.mimeType])).toEqual([
    ["game.js", "text/javascript"],
    ["game.wasm", "application/wasm"],
    ["game.pck", "application/octet-stream"],
    ["poster.png", "image/png"],
  ]);
  expect(result.directoryName).toBe(path.basename(directory));
  expect(result.manifestBytes.toString().endsWith("\n")).toBe(true);
});

it("computes a file checksum", async () => {
  const file = path.join(directory, "x");
  await writeFile(file, "abc");
  expect(await fileChecksum(file)).toBe(digest(Buffer.from("abc")));
});

it("carries the refusal in the error", () => {
  expect(new WebPackageError("files").refusal).toBe("files");
});

it("refuses a manifest that is no file, too large, or unreadable", async () => {
  const asDirectory = path.join(directory, "pages-web-export.json");
  await mkdir(asDirectory);
  expect(await inspectWebPackage(asDirectory)).toBe("files");
  await rm(asDirectory, { recursive: true });
  await writeFile(asDirectory, " ".repeat(64 * 1024 + 1));
  expect(await inspectWebPackage(asDirectory)).toBe("tooLarge");
  await writeFile(asDirectory, "{nope");
  expect(await inspectWebPackage(asDirectory)).toBe("format");
  await writeFile(asDirectory, "{}");
  expect(await inspectWebPackage(asDirectory)).toBe("format");
});

it("refuses manifests that break the package rules", async () => {
  const names = (list: readonly string[], extra = {}): string =>
    manifestOf(
      list.map((name) => listed(name, SCRIPT)),
      extra,
    );
  const check = async (manifest: string): Promise<unknown> =>
    inspectWebPackage(await writePackage({ manifest }));
  expect(await check(names(["game.js", "game.js", "game.pck"]))).toBe("format");
  expect(await check(names(["game.js", "game.wasm", "other.txt"]))).toBe(
    "format",
  );
  expect(
    await check(names(["game.js", "game.wasm", "game.audio.worklet.js"])),
  ).toBe("files");
  expect(
    await check(
      names(["game.js", "game.wasm", "game.pck", "game.audio.worklet.js"], {
        poster: "game.audio.worklet.js",
      }),
    ),
  ).toBe("format");
  expect(
    await check(
      names(["game.js", "game.wasm", "game.pck"], { poster: "poster.png" }),
    ),
  ).toBe("format");
  const big = manifestOf([
    { path: "game.js", sizeBytes: 128 * 1024 * 1024, sha256: "a".repeat(64) },
    { path: "game.wasm", sizeBytes: 100 * 1024 * 1024, sha256: "a".repeat(64) },
    { path: "game.pck", sizeBytes: 1, sha256: "a".repeat(64) },
  ]);
  expect(await check(big)).toBe("tooLarge");
});

it("refuses missing files, links out of the directory and wrong sizes", async () => {
  const manifestPath = await writePackage();
  await rm(path.join(directory, "game.pck"));
  expect(await inspectWebPackage(manifestPath)).toBe("files");

  await writePackage();
  const elsewhere = await mkdtemp(path.join(path.dirname(directory), "other-"));
  try {
    await writeFile(path.join(elsewhere, "real.js"), SCRIPT);
    await rm(path.join(directory, "game.js"));
    await symlink(
      path.join(elsewhere, "real.js"),
      path.join(directory, "game.js"),
    );
    expect(await inspectWebPackage(manifestPath)).toBe("files");
  } finally {
    await rm(elsewhere, { recursive: true, force: true });
  }

  await rm(path.join(directory, "game.js"));
  await mkdir(path.join(directory, "game.js"));
  expect(await inspectWebPackage(manifestPath)).toBe("files");

  await rm(path.join(directory, "game.js"), { recursive: true });
  await writeFile(path.join(directory, "game.js"), "short");
  expect(await inspectWebPackage(manifestPath)).toBe("files");
});

it("refuses files with the wrong first bytes or checksum", async () => {
  const manifestPath = await writePackage();
  await writeFile(path.join(directory, "game.wasm"), Buffer.from("XXXXXX"));
  expect(await inspectWebPackage(manifestPath)).toBe("format");

  const tiny = Buffer.from([0x00, 0x61]);
  await writeFile(path.join(directory, "game.wasm"), tiny);
  await writeFile(
    manifestPath,
    manifestOf([
      listed("game.js", SCRIPT),
      listed("game.wasm", tiny),
      listed("game.pck", PCK),
    ]),
  );
  expect(await inspectWebPackage(manifestPath)).toBe("format");

  await writePackage();
  await writeFile(
    path.join(directory, "game.js"),
    Buffer.from("console.log(2)"),
  );
  expect(await inspectWebPackage(manifestPath)).toBe("checksum");
});
