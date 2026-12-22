import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { localToolDirectories } from "@/scripts/runner/local-accounts.mjs";

describe("managed local CLI directories", () => {
  let root = "";

  async function release(tool: string, name: string): Promise<string> {
    const directory = path.join(
      root,
      tool,
      "releases",
      name,
      "node_modules",
      ".bin",
    );
    await mkdir(directory, { recursive: true });
    return directory;
  }

  async function pointer(file: string, content: unknown): Promise<void> {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), JSON.stringify(content));
  }

  beforeEach(async () => {
    const parent = path.join(process.cwd(), ".native-cli-tests");
    await mkdir(parent, { recursive: true });
    root = await mkdtemp(path.join(parent, "tools-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it.each(["claude", "codex"])(
    "prefers the published %s pair over the older single pointer",
    async (tool) => {
      await release(tool, "old");
      const current = await release(tool, "new");
      await pointer(`${tool}/active.json`, { current: "old" });
      await pointer(`pairs/${tool}.json`, {
        members: { [tool]: { current: "new" } },
      });
      await expect(localToolDirectories(root)).resolves.toEqual([current]);
    },
  );

  it("uses the single pointer while no pair is published", async () => {
    const current = await release("claude", "old");
    await pointer("claude/active.json", { current: "old" });
    await expect(localToolDirectories(root)).resolves.toEqual([current]);
  });

  it.each([
    { label: "a removed member", pair: { members: {} } },
    {
      label: "a missing release",
      pair: { members: { claude: { current: "gone" } } },
    },
    {
      label: "a name outside the releases",
      pair: { members: { claude: { current: ".." } } },
    },
  ])("skips $label without reviving the single pointer", async ({ pair }) => {
    await release("claude", "old");
    await pointer("claude/active.json", { current: "old" });
    await pointer("pairs/claude.json", pair);
    await expect(localToolDirectories(root)).resolves.toEqual([]);
  });
});
