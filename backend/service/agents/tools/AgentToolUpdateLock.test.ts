import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentToolUpdateLock } from "./AgentToolUpdateLock";

import type { AgentToolOperationView } from "@/definition/AgentTools";

interface FileSystemDouble {
  files: Map<string, string>;
  /** Contents of `/proc/<pid>/stat` by process ID; a missing process is gone. */
  processes: Map<number, string>;
  failures: Map<string, unknown>;
  writeCalls: string[];
}

const fake = vi.hoisted(() => {
  const state: FileSystemDouble = {
    files: new Map(),
    processes: new Map(),
    failures: new Map(),
    writeCalls: [],
  };
  const fail = (step: string): void => {
    if (state.failures.has(step)) {
      const error: unknown = state.failures.get(step);
      throw error;
    }
  };
  const coded = (code: string): Error =>
    Object.assign(new Error(code), { code });
  return {
    state,
    coded,
    mkdir: vi.fn(() => Promise.resolve()),
    readFile: vi.fn((file: string) => {
      const match = /^\/proc\/(\d+)\/stat$/u.exec(file);
      if (match) {
        const content = state.processes.get(Number(match[1]));
        return content === undefined
          ? Promise.reject(coded("ENOENT"))
          : Promise.resolve(content);
      }
      fail(`read:${file.split("/").at(-1) ?? ""}`);
      const content = state.files.get(file);
      return content === undefined
        ? Promise.reject(coded("ENOENT"))
        : Promise.resolve(content);
    }),
    readdir: vi.fn((directory: string) => {
      fail("readdir");
      const names = [...state.files.keys()]
        .filter((file) => file.startsWith(`${directory}/`))
        .map((file) => file.slice(directory.length + 1));
      return names.length === 0
        ? Promise.reject(coded("ENOENT"))
        : Promise.resolve(names);
    }),
    rename: vi.fn((from: string, to: string) => {
      fail("rename");
      state.files.set(to, state.files.get(from) ?? "");
      state.files.delete(from);
      return Promise.resolve();
    }),
    rm: vi.fn((file: string) => {
      state.files.delete(file);
      return Promise.resolve();
    }),
    writeFile: vi.fn(
      (file: string, content: string, options: { flag: string }) => {
        state.writeCalls.push(file);
        fail(`write:${file.endsWith(".lock") ? "lock" : "operation"}`);
        if (options.flag === "wx" && state.files.has(file))
          return Promise.reject(coded("EEXIST"));
        state.files.set(file, content);
        return Promise.resolve();
      },
    ),
  };
});

vi.mock("node:fs/promises", () => ({
  mkdir: fake.mkdir,
  readFile: fake.readFile,
  readdir: fake.readdir,
  rename: fake.rename,
  rm: fake.rm,
  writeFile: fake.writeFile,
}));

const ROOT = "/tools";
const REAL_WRITE = fake.writeFile.getMockImplementation();

function stat(start: string): string {
  return `1 (name with ) paren) S ${Array(18).fill("0").join(" ")} ${start} 9`;
}

function lockOf(key: string): string {
  return `${ROOT}/locks/${key}.lock`;
}

function operation(
  state: AgentToolOperationView["state"] = "running",
): AgentToolOperationView {
  return {
    action: "update",
    state,
    phase: "resolving",
    diagnostic: null,
    retryAction: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: null,
  };
}

function ownerOf(key: string): unknown {
  const parsed: unknown = JSON.parse(fake.state.files.get(lockOf(key)) ?? "");
  return parsed;
}

function holder(processId: number, startedAt: string): string {
  return JSON.stringify({ processId, startedAt });
}

beforeEach(() => {
  vi.clearAllMocks();
  if (REAL_WRITE) fake.writeFile.mockImplementation(REAL_WRITE);
  fake.state.files.clear();
  fake.state.processes.clear();
  fake.state.failures.clear();
  fake.state.writeCalls.length = 0;
  fake.state.processes.set(process.pid, stat("4242"));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("AgentToolUpdateLock acquire", () => {
  it("creates the lock with the process start time and removes it on release", async () => {
    const lock = new AgentToolUpdateLock(ROOT);
    const release = await lock.acquire("codex");
    expect(ownerOf("codex")).toEqual({
      processId: process.pid,
      startedAt: "4242",
    });
    await release();
    expect(fake.state.files.has(lockOf("codex"))).toBe(false);
  });

  it("falls back to a random start identity without /proc", async () => {
    fake.state.processes.clear();
    const lock = new AgentToolUpdateLock(ROOT);
    await lock.acquire("codex");
    await lock.acquire("claude");
    expect(ownerOf("codex")).toHaveProperty("processId", process.pid);
    expect(ownerOf("codex")).toHaveProperty("startedAt");
    expect(fake.state.files.get(lockOf("claude"))).toBe(
      fake.state.files.get(lockOf("codex")),
    );
  });

  it("falls back to a random start identity for a truncated stat", async () => {
    fake.state.processes.set(process.pid, "1 (name) S 0");
    const lock = new AgentToolUpdateLock(ROOT);
    await lock.acquire("codex");
    expect(ownerOf("codex")).not.toMatchObject({ startedAt: "0" });
  });

  it("shares a nested acquisition and releases once the last holder is done", async () => {
    const lock = new AgentToolUpdateLock(ROOT);
    const outer = await lock.acquire("codex");
    const inner = await lock.acquire("codex");
    await inner();
    await inner();
    expect(fake.state.files.has(lockOf("codex"))).toBe(true);
    await outer();
    expect(fake.state.files.has(lockOf("codex"))).toBe(false);
  });

  it("releases safely when the held count is already gone", async () => {
    const lock = new AgentToolUpdateLock(ROOT);
    const release = await lock.acquire("codex");
    const held = Reflect.get(lock, "held") as Map<string, number>;
    held.delete("codex");
    await release();
    expect(fake.state.files.has(lockOf("codex"))).toBe(false);
  });

  it("refuses while another live process holds the lock", async () => {
    fake.state.processes.set(77, stat("9"));
    fake.state.files.set(lockOf("codex"), holder(77, "9"));
    fake.state.files.set(lockOf("update_search"), holder(77, "9"));
    const lock = new AgentToolUpdateLock(ROOT);
    await expect(lock.acquire("codex")).rejects.toMatchObject({
      tool: "codex",
      status: "updating",
      diagnostic: "update_running",
    });
    await expect(lock.acquire("update_search")).rejects.toMatchObject({
      tool: "workspace",
    });
  });

  it.each([
    ["a process that ended", holder(77, "9")],
    ["a reused process ID", holder(process.pid, "1")],
    ["unreadable content", "{nope"],
    ["an unexpected shape", JSON.stringify({ processId: "x" })],
    ["a non-object", "[]"],
  ])("replaces a lock left by %s", async (_, content) => {
    fake.state.files.set(lockOf("codex"), content);
    const lock = new AgentToolUpdateLock(ROOT);
    await lock.acquire("codex");
    expect(ownerOf("codex")).toEqual({
      processId: process.pid,
      startedAt: "4242",
    });
  });

  it("fails when another process takes the lock while a stale one is replaced", async () => {
    fake.state.files.set(lockOf("codex"), holder(77, "9"));
    fake.writeFile.mockImplementation(() =>
      Promise.reject(fake.coded("EEXIST")),
    );
    const lock = new AgentToolUpdateLock(ROOT);
    await expect(lock.acquire("codex")).rejects.toMatchObject({
      diagnostic: "update_running",
    });
  });

  it("rethrows unexpected errors", async () => {
    const lock = new AgentToolUpdateLock(ROOT);
    fake.state.failures.set("write:lock", fake.coded("EACCES"));
    await expect(lock.acquire("codex")).rejects.toThrow("EACCES");
    fake.state.failures.clear();
    fake.state.files.set(lockOf("claude"), holder(77, "9"));
    fake.state.failures.set("read:claude.lock", new Error("io"));
    await expect(lock.acquire("claude")).rejects.toThrow("io");
  });
});

describe("AgentToolUpdateLock isHeld", () => {
  it("is true for a lock held in this process", async () => {
    const lock = new AgentToolUpdateLock(ROOT);
    await lock.acquire("codex");
    expect(await lock.isHeld("codex")).toBe(true);
  });

  it("follows a live owner of another process", async () => {
    const lock = new AgentToolUpdateLock(ROOT);
    expect(await lock.isHeld("codex")).toBe(false);
    fake.state.files.set(lockOf("codex"), holder(77, "9"));
    expect(await lock.isHeld("codex")).toBe(false);
    fake.state.processes.set(77, stat("9"));
    expect(await lock.isHeld("codex")).toBe(true);
  });
});

describe("AgentToolUpdateLock operations", () => {
  it("keeps the last state of each tool in order", async () => {
    const lock = new AgentToolUpdateLock(ROOT);
    lock.saveOperation("codex", operation("running"));
    lock.saveOperation("codex", operation("succeeded"));
    lock.saveOperation("claude", operation("failed"));
    await vi.waitFor(() => {
      expect(fake.state.files.size).toBe(2);
    });
    const kept = await lock.readOperations();
    expect(kept.get("codex")?.state).toBe("succeeded");
    expect(kept.get("claude")?.state).toBe("failed");
    expect([...fake.state.files.keys()].some((f) => f.endsWith(".tmp"))).toBe(
      false,
    );
  });

  it("warns when a state could not be kept", async () => {
    const lock = new AgentToolUpdateLock(ROOT);
    fake.state.failures.set("write:operation", fake.coded("ENOSPC"));
    lock.saveOperation("codex", operation());
    await vi.waitFor(() => {
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining("ENOSPC"),
      );
    });
    fake.state.failures.set("write:operation", "plain");
    lock.saveOperation("claude", operation());
    await vi.waitFor(() => {
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining("unknown"),
      );
    });
    fake.state.failures.set("write:operation", new Error("no code"));
    lock.saveOperation("opencode", operation());
    await vi.waitFor(() => {
      expect(console.warn).toHaveBeenCalledTimes(3);
    });
  });

  it("reads nothing without a directory and rethrows other read errors", async () => {
    const lock = new AgentToolUpdateLock(ROOT);
    expect((await lock.readOperations()).size).toBe(0);
    fake.state.failures.set("readdir", new Error("io"));
    await expect(lock.readOperations()).rejects.toThrow("io");
    fake.state.failures.set("readdir", "plain");
    await expect(lock.readOperations()).rejects.toBe("plain");
  });

  it("leaves out foreign, unknown and unreadable entries", async () => {
    const directory = `${ROOT}/operations`;
    fake.state.files.set(
      `${directory}/codex.json`,
      JSON.stringify(operation()),
    );
    fake.state.files.set(`${directory}/notes.txt`, "x");
    fake.state.files.set(
      `${directory}/unknown.json`,
      JSON.stringify(operation()),
    );
    fake.state.files.set(`${directory}/claude.json`, "{nope");
    for (const [id, content] of [
      ["opencode", "[]"],
      ["node", JSON.stringify({ ...operation(), action: 1 })],
      ["python", JSON.stringify({ ...operation(), state: "paused" })],
      ["firefox", JSON.stringify({ ...operation(), phase: 1 })],
      ["chromium", JSON.stringify({ ...operation(), startedAt: 1 })],
    ] as const)
      fake.state.files.set(`${directory}/${id}.json`, content);
    const lock = new AgentToolUpdateLock(ROOT);
    const kept = await lock.readOperations();
    expect([...kept.keys()]).toEqual(["codex"]);
    expect(console.warn).toHaveBeenCalledOnce();
  });
});
