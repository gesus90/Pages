import { beforeEach, describe, expect, it, vi } from "vitest";

import { SwarmGitProbe } from "./SwarmGitProbe";

const doubles = vi.hoisted(() => ({
  git: vi.fn<(args: readonly string[]) => string>(),
  read: vi.fn<(file: string) => Promise<{ byteLength: number } | Buffer>>(),
}));

vi.mock("node:child_process", () => ({
  execFile: (
    command: string,
    args: readonly string[],
    options: unknown,
    callback: (error: Error | null, value?: { stdout: string }) => void,
  ) => {
    try {
      callback(null, { stdout: doubles.git(args) });
    } catch (error: unknown) {
      callback(error as Error);
    }
  },
}));
vi.mock("node:fs/promises", () => ({
  readFile: (file: string) => doubles.read(file),
}));

const MODES = "100644 100644 100644 aaa bbb";
const EMPTY_INDEX_DIGEST =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function answer(root: string, status: string, head = "abc\n"): void {
  doubles.git.mockImplementation((args) => {
    if (args.includes("status")) return status;
    if (args[0] === "rev-parse" && args.includes("HEAD")) {
      if (!head) throw new Error("no head");
      return head;
    }
    if (args[0] === "rev-parse") return `${root}\n`;
    return "";
  });
}

describe("SwarmGitProbe", () => {
  beforeEach(() => {
    doubles.git.mockReset();
    doubles.read.mockReset();
  });

  it("snapshots the work tree root with content digests", async () => {
    answer("/repo", `1 .M N... ${MODES} src/a b.ts\0? new.ts\0# header\0`);
    doubles.read.mockImplementation(() => Promise.resolve(Buffer.from("x")));

    const state = await new SwarmGitProbe("/repo").snapshot();

    expect(state.head).toBe("abc");
    expect(state.index).toBe(EMPTY_INDEX_DIGEST);
    expect([...state.entries.keys()]).toStrictEqual(["src/a b.ts", "new.ts"]);
    expect(state.entries.get("new.ts")).toMatch(/^\? [0-9a-f]{64}$/);
  });

  it("makes paths relative to a subdirectory and tracks renames", async () => {
    answer(
      "/repo",
      `2 R. N... ${MODES} R100 pkg/new.ts\0pkg/old.ts\0? other/x.ts\0`,
      "",
    );
    doubles.read.mockRejectedValue(new Error("gone"));

    const state = await new SwarmGitProbe("/repo/pkg").snapshot();

    expect(state.head).toBe("");
    expect(state.entries.get("new.ts")).toMatch(/ missing$/);
    expect(state.entries.get("old.ts")).toBe("renamed-to new.ts");
    expect(state.entries.get("../other/x.ts")).toMatch(/ missing$/);
  });

  it("keeps the origin of a rename at the root", async () => {
    answer("/repo", `2 R. N... ${MODES} R100 new.ts\0old.ts\0`);
    doubles.read.mockResolvedValue(Buffer.from("x"));

    const state = await new SwarmGitProbe("/repo").snapshot();

    expect(state.entries.get("old.ts")).toBe("renamed-to new.ts");
  });

  it("counts a large file by its size", async () => {
    answer("/repo", "? big.bin\0");
    doubles.read.mockResolvedValue({ byteLength: 16 * 1024 * 1024 + 1 });

    const state = await new SwarmGitProbe("/repo").snapshot();

    expect(state.entries.get("big.bin")).toBe(`? size:${16 * 1024 * 1024 + 1}`);
  });

  it("reads no content beyond the entry limit", async () => {
    const status = Array.from({ length: 5001 }, (_, i) => `? f${i}`).join("\0");
    answer("/repo", status);
    doubles.read.mockResolvedValue(Buffer.from("x"));

    const state = await new SwarmGitProbe("/repo").snapshot();

    expect(doubles.read).toHaveBeenCalledTimes(5000);
    expect(state.entries.get("f5000")).toBe("? unread");
  });
});
