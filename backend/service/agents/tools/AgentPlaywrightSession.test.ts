import { randomUUID } from "node:crypto";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { agentPlaywrightServer } from "./AgentPlaywrightSession";
import { AgentToolReadinessError } from "./AgentToolReadinessError";

import type * as FsPromises from "node:fs/promises";
import type { AgentPlanSessionInput } from "@/backend/agents/AgentPlanExecution";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentToolId } from "@/definition/AgentTools";
import type { AgentToolLocation } from "./AgentToolContracts";

const guard = vi.hoisted(
  (): { mkdirFailure: unknown; realpathOverride: string | null } => ({
    mkdirFailure: null,
    realpathOverride: null,
  }),
);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    mkdir: (...parameters: Parameters<typeof actual.mkdir>) => {
      if (guard.mkdirFailure !== null) {
        const failure = guard.mkdirFailure;
        guard.mkdirFailure = null;
        return Promise.reject(failure);
      }
      return actual.mkdir(...parameters);
    },
    realpath: async (file: string) =>
      guard.realpathOverride !== null && file.includes(".pages-artifacts")
        ? guard.realpathOverride
        : actual.realpath(file),
  };
});

const CONNECTION: AgentConnectionRecord = {
  isActive: true,
  id: "connection",
  name: "Connection",
  provider: "codex_cli",
  hasApiKey: false,
  testModel: null,
  reasoningEffort: null,
  cliLoggedInAt: null,
  cliAccountLabel: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

let workspace = "";

function input(
  overrides: Partial<AgentPlanSessionInput> = {},
): AgentPlanSessionInput {
  return {
    agent: { connection: CONNECTION, model: "model", reasoningEffort: null },
    userId: "user",
    prompt: "Work",
    directory: workspace,
    options: {
      access: "yolo",
      shell: true,
      web: false,
      timeoutMinutes: 0,
      browser: true,
    },
    instanceId: "instance-1",
    ...overrides,
  };
}

function tool(file: string, release: string | null): AgentToolLocation {
  return { file, source: "managed", release, version: "1.0.0" };
}

function locations(
  entries: readonly [AgentToolId, AgentToolLocation][],
): ReadonlyMap<AgentToolId, AgentToolLocation> {
  return new Map(entries);
}

const READY = locations([
  ["playwright_mcp", tool("/tools/playwright/mcp", "/tools/playwright")],
  ["chromium", tool("/tools/chromium/chrome", "/tools/chromium")],
]);

describe("agentPlaywrightServer", () => {
  beforeEach(async () => {
    workspace = pagesTempDirectory("playwright-session", randomUUID());
    await mkdir(workspace, { recursive: true });
    guard.mkdirFailure = null;
    guard.realpathOverride = null;
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it("offers no server unless the session asked for a browser", async () => {
    const withoutBrowser = input({
      options: { access: "yolo", shell: true, web: false, timeoutMinutes: 0 },
    });
    await expect(
      agentPlaywrightServer(withoutBrowser, READY),
    ).resolves.toBeNull();
    const chat = input({
      chat: {
        resumeSessionId: null,
        listener: { update: vi.fn(), prompted: vi.fn(), closed: vi.fn() },
      },
    });
    await expect(agentPlaywrightServer(chat, READY)).resolves.toBeNull();
  });

  it("requires write access for the browser", async () => {
    const readOnly = input({
      options: {
        access: "read_only",
        shell: false,
        web: false,
        timeoutMinutes: 0,
        browser: true,
      },
    });
    await expect(agentPlaywrightServer(readOnly, READY)).rejects.toMatchObject({
      tool: "playwright_mcp",
      status: "unsupported",
      diagnostic: "browser_permission_required",
    });
  });

  it("requires the MCP server and an installed Chromium generation", async () => {
    const expected = { tool: "chromium", diagnostic: "not_installed" };
    await expect(
      agentPlaywrightServer(input(), locations([])),
    ).rejects.toBeInstanceOf(AgentToolReadinessError);
    await expect(
      agentPlaywrightServer(
        input(),
        locations([["playwright_mcp", tool("/mcp", null)]]),
      ),
    ).rejects.toMatchObject(expected);
    await expect(
      agentPlaywrightServer(
        input(),
        locations([
          ["playwright_mcp", tool("/mcp", null)],
          ["chromium", tool("/chrome", null)],
        ]),
      ),
    ).rejects.toMatchObject(expected);
  });

  it("builds the isolated server inside the workspace artifacts", async () => {
    const server = await agentPlaywrightServer(input(), READY);
    const output = path.join(workspace, ".pages-artifacts", "instance-1");
    expect(server).toEqual({
      name: "playwright",
      command: "/tools/playwright/mcp",
      args: [
        "--headless",
        "--browser",
        "chromium",
        "--isolated",
        "--sandbox",
        "--save-session",
        "--output-dir",
        output,
      ],
      env: [
        {
          name: "PLAYWRIGHT_BROWSERS_PATH",
          value: "/tools/chromium/browsers",
        },
        { name: "PAGES_RUN_INSTANCE", value: "instance-1" },
        { name: "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD", value: "1" },
      ],
    });
    await expect(agentPlaywrightServer(input(), READY)).resolves.toEqual(
      server,
    );
  });
});

describe("agentPlaywrightServer output directory", () => {
  beforeEach(async () => {
    workspace = pagesTempDirectory("playwright-session", randomUUID());
    await mkdir(workspace, { recursive: true });
    guard.mkdirFailure = null;
    guard.realpathOverride = null;
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it("rejects an invalid session identifier", async () => {
    await expect(
      agentPlaywrightServer(input({ instanceId: "../escape" }), READY),
    ).rejects.toThrow("Invalid browser session identifier");
  });

  it("rejects an artifact folder that is a symbolic link or a file", async () => {
    const root = path.join(workspace, ".pages-artifacts");
    await mkdir(path.join(workspace, "elsewhere"));
    await symlink(path.join(workspace, "elsewhere"), root);
    await expect(agentPlaywrightServer(input(), READY)).rejects.toThrow(
      "Unsafe browser output directory",
    );
    await rm(root);
    await writeFile(root, "x");
    await expect(agentPlaywrightServer(input(), READY)).rejects.toThrow(
      "Unsafe browser output directory",
    );
  });

  it("rethrows other folder creation failures", async () => {
    await expect(
      agentPlaywrightServer(
        input({ directory: path.join(workspace, "missing", "deep") }),
        READY,
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    guard.mkdirFailure = new Error("no code");
    await expect(agentPlaywrightServer(input(), READY)).rejects.toThrow(
      "no code",
    );
    guard.mkdirFailure = "not an error";
    await expect(agentPlaywrightServer(input(), READY)).rejects.toBe(
      "not an error",
    );
  });

  it("rejects output that resolves outside the workspace", async () => {
    guard.realpathOverride = path.join(workspace, "..", "outside");
    await expect(agentPlaywrightServer(input(), READY)).rejects.toThrow(
      "Browser output outside workspace",
    );
  });
});
