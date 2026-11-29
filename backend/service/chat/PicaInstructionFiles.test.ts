import { expect, it, vi } from "vitest";

import {
  PICA_INSTRUCTION_DIRECTORY,
  readPicaInstructions,
} from "./PicaInstructionFiles";

const files = vi.hoisted(() => ({
  lstat: vi.fn(),
  readFile: vi.fn(),
}));
const logging = vi.hoisted(() => ({
  logEvent: vi.fn(),
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

vi.mock("node:fs/promises", () => files);
vi.mock("@/backend/logging/Logger", () => logging);

function regularFile(size = 10): { isFile: () => boolean; size: number } {
  return { isFile: () => true, size };
}

function readsOf(...entries: { entry: unknown; bytes?: Buffer }[]): void {
  for (const { entry, bytes } of entries) {
    files.lstat.mockResolvedValueOnce(entry);
    if (bytes) files.readFile.mockResolvedValueOnce(bytes);
  }
}

async function reasonOf(): Promise<unknown> {
  await expect(readPicaInstructions()).rejects.toThrow(
    "instructionsUnavailable",
  );
  return logging.logEvent.mock.calls.at(-1)?.[0].metadata.reason;
}

it("reads both files from the fixed directory, trimmed", async () => {
  readsOf(
    { entry: regularFile(), bytes: Buffer.from("  soul \n") },
    { entry: regularFile(), bytes: Buffer.from("agents") },
  );

  await expect(readPicaInstructions()).resolves.toEqual({
    soul: "soul",
    agents: "agents",
  });
  expect(PICA_INSTRUCTION_DIRECTORY.endsWith("/pica/")).toBe(true);
  expect(files.lstat).toHaveBeenCalledWith(
    `${PICA_INSTRUCTION_DIRECTORY}SOUL.md`,
  );
});

it("names a file that is no regular file", async () => {
  readsOf({ entry: { isFile: () => false, size: 0 } });

  await expect(reasonOf()).resolves.toBe("notARegularFile");
  expect(logging.logDiagnostic).toHaveBeenCalled();
});

it("names a file that is too large, not UTF-8 or empty", async () => {
  readsOf({ entry: regularFile(70_000) });
  await expect(reasonOf()).resolves.toBe("tooLarge");

  readsOf({ entry: regularFile(), bytes: Buffer.from([0xff, 0xfe]) });
  await expect(reasonOf()).resolves.toBe("notUtf8");

  readsOf({ entry: regularFile(), bytes: Buffer.from("  \n") });
  await expect(reasonOf()).resolves.toBe("empty");
});

it("names a file system code, an error name or a type", async () => {
  files.lstat.mockRejectedValueOnce(
    Object.assign(new Error("gone"), { code: "ENOENT" }),
  );
  await expect(reasonOf()).resolves.toBe("ENOENT");

  files.lstat.mockRejectedValueOnce(new TypeError("odd"));
  await expect(reasonOf()).resolves.toBe("TypeError");

  files.lstat.mockRejectedValueOnce(Object.assign(new Error("x"), { code: 5 }));
  await expect(reasonOf()).resolves.toBe("Error");

  files.lstat.mockRejectedValueOnce("text");
  await expect(reasonOf()).resolves.toBe("string");
});
