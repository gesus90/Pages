import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { expect, it } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { AgentBrowserRuntimeFiles } from "./AgentBrowserRuntimeFiles";

import type { PicaBrowserStorageState } from "./PicaBrowserSession";

const storage: PicaBrowserStorageState = { cookies: [], origins: [] };

async function directoryOf(): Promise<string> {
  const directory = path.join(
    pagesTempDirectory("agent-browser-runtime-files-test"),
    crypto.randomUUID(),
  );
  await mkdir(directory, { recursive: true });
  return directory;
}

it("writes private state, removes it and closes the mounts", async () => {
  const directory = await directoryOf();
  const files = new AgentBrowserRuntimeFiles(directory);

  const file = await files.write("conversation", storage);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(storage);
  expect((await stat(file)).mode & 0o777).toBe(0o600);

  const second = await files.write("conversation", storage).catch(() => null);
  expect(second).toBeNull();

  await files.remove(file);
  await expect(stat(file)).rejects.toThrow();
  await files.write("conversation", storage);

  const root = path.dirname(path.dirname(file));
  await files.close();
  await expect(stat(root)).rejects.toThrow();
});

it("closes without a mount and uses a default root", async () => {
  await expect(new AgentBrowserRuntimeFiles().close()).resolves.toBeUndefined();
});
