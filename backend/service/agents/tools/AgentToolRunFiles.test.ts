import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { AgentToolRunFiles } from "./AgentToolRunFiles";

import type { AgentToolStorage } from "./AgentToolContracts";

let root = "";

function storage(): AgentToolStorage {
  return {
    root,
    home: async () => ({ root, home: root, config: root, work: root }),
    current: async () => null,
    previous: async () => null,
    candidate: async () => {
      throw new Error("unused");
    },
    activate: async () => undefined,
    discard: async () => undefined,
    remove: async () => undefined,
    readEnabled: async () => [],
    writeEnabled: async () => undefined,
  };
}

async function exists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

describe("AgentToolRunFiles", () => {
  beforeEach(async () => {
    root = pagesTempDirectory("agent-tool-run-files", randomUUID());
    await mkdir(path.join(root, "probe"), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("removes loose probe files and abandoned run directories on startup", async () => {
    const files = new AgentToolRunFiles(storage());
    const probe = path.join(root, "probe");
    await mkdir(path.join(probe, "tmp", "abandoned"), { recursive: true });
    await mkdir(path.join(probe, "kept-directory"));
    await writeFile(path.join(probe, "loose.txt"), "x");
    await files.initialize();
    expect(await exists(path.join(probe, "loose.txt"))).toBe(false);
    expect(await exists(path.join(probe, "kept-directory"))).toBe(true);
    expect(await readdir(path.join(probe, "tmp"))).toEqual([]);
  });

  it("keeps the directory of a live run and an installation that is already registered", async () => {
    const files = new AgentToolRunFiles(storage());
    await files.install(async () => {
      await files.temporary(async (directory) => {
        await files.initialize();
        expect(await exists(directory)).toBe(true);
      });
    });
  });

  it("runs installations of one cache one after another and clears the cache", async () => {
    const files = new AgentToolRunFiles(storage());
    const cache = path.join(root, "npm-cache");
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mkdir(cache);
    const first = files.install(async () => {
      order.push("first start");
      await gate;
      order.push("first end");
      throw new Error("failed");
    });
    const second = files.install(async () => {
      order.push("second");
      expect(await exists(cache)).toBe(false);
    });
    await Promise.resolve();
    release();
    await expect(first).rejects.toThrow("failed");
    await second;
    expect(order).toEqual(["first start", "first end", "second"]);
    expect(await exists(cache)).toBe(false);
  });

  it("gives a run a private directory that is removed after every outcome", async () => {
    const files = new AgentToolRunFiles(storage());
    let seen = "";
    const result = await files.temporary(async (directory) => {
      seen = directory;
      expect((await stat(directory)).mode & 0o077).toBe(0);
      return "done";
    });
    expect(result).toBe("done");
    expect(await exists(seen)).toBe(false);
    await expect(
      files.temporary(async (directory) => {
        seen = directory;
        await writeFile(path.join(directory, "file"), "x");
        throw new Error("cancelled");
      }),
    ).rejects.toThrow("cancelled");
    expect(await exists(seen)).toBe(false);
  });

  it("refuses a temporary root that other users can write", async () => {
    const files = new AgentToolRunFiles(storage());
    const temporary = path.join(root, "probe", "tmp");
    await mkdir(temporary);
    await chmod(temporary, 0o777);
    await expect(files.temporary(async () => "x")).rejects.toThrow(
      "Unsafe probe temporary directory",
    );
  });

  it("refuses a temporary root that is a symbolic link", async () => {
    const files = new AgentToolRunFiles(storage());
    const target = path.join(root, "target");
    await mkdir(target, { mode: 0o700 });
    await symlink(target, path.join(root, "probe", "tmp"));
    await expect(files.temporary(async () => "x")).rejects.toThrow(
      "Unsafe probe temporary directory",
    );
  });
});
