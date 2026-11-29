import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentToolFiles } from "./AgentToolFiles";
import { AgentToolHealthService } from "./AgentToolHealthService";
import { AgentToolInstaller } from "./AgentToolInstaller";
import { AgentToolManagerService } from "./AgentToolManagerService";
import { agentToolDefinition } from "./AgentToolRegistry";
import { createAgentToolManager } from "./AgentToolServices";

import type { CliLocator } from "@/backend/agents/cli/CliLocator";
import type { CliProcessRunner } from "@/backend/agents/cli/CliProcessRunner";
import type { AgentToolLocation } from "./AgentToolContracts";

const fileSystem = vi.hoisted(() => ({
  access: vi.fn(),
  realpath: vi.fn(),
  homedir: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  access: fileSystem.access,
  realpath: fileSystem.realpath,
}));
vi.mock("node:os", () => ({ homedir: fileSystem.homedir }));
vi.mock("./AgentToolFiles", () => ({
  AgentToolFiles: vi.fn(function files() {
    return { root: "/instance/tools", current: vi.fn() };
  }),
}));
vi.mock("./AgentToolHealthGate", () => ({ AgentToolHealthGate: vi.fn() }));
vi.mock("./AgentToolHealthService", () => ({
  AgentToolHealthService: vi.fn(),
}));
vi.mock("./AgentToolInstaller", () => ({ AgentToolInstaller: vi.fn() }));
vi.mock("./AgentToolManagerService", () => ({
  AgentToolManagerService: vi.fn(),
}));
vi.mock("./AgentToolReleaseCheck", () => ({ AgentToolReleaseCheck: vi.fn() }));
vi.mock("./AgentToolRuntimePaths", () => ({
  registerManagedRuntimes: vi.fn(),
}));
vi.mock("./AgentToolUpdateSearch", () => ({ AgentToolUpdateSearch: vi.fn() }));

interface ManagerInput {
  readonly files: { readonly current: ReturnType<typeof vi.fn> };
  readonly system: (tool: unknown) => Promise<AgentToolLocation | null>;
  readonly activities: (id: string) => unknown;
}

interface InstallerInput {
  readonly resolve: (id: string) => Promise<AgentToolLocation | null>;
}

const locate = vi.fn();
const toolActivities = vi.fn();

function build(): { manager: ManagerInput; installer: InstallerInput } {
  createAgentToolManager({
    instanceDirectory: "/instance",
    locator: { locate } as unknown as CliLocator,
    runner: { toolActivities } as unknown as CliProcessRunner,
  });
  const manager = vi.mocked(AgentToolManagerService).mock.calls[0]?.[0];
  const installer = vi.mocked(AgentToolInstaller).mock.calls[0]?.[0];
  return {
    manager: manager as unknown as ManagerInput,
    installer: installer as unknown as InstallerInput,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fileSystem.homedir.mockReturnValue("/home/user");
  fileSystem.realpath.mockImplementation((file: string) =>
    Promise.resolve(file),
  );
});

describe("createAgentToolManager", () => {
  it("builds the file store below the instance directory", () => {
    build();
    expect(AgentToolFiles).toHaveBeenCalledWith(
      path.join("/instance", "tools"),
    );
    expect(AgentToolHealthService).toHaveBeenCalledOnce();
  });

  it("forwards process activities of the tool directory", () => {
    const { manager } = build();
    toolActivities.mockReturnValue(["activity"]);
    expect(manager.activities("codex")).toEqual(["activity"]);
    expect(toolActivities).toHaveBeenCalledWith(
      path.join("/instance/tools", "codex"),
    );
  });

  describe("system locations", () => {
    it("knows no system browser", async () => {
      const { manager } = build();
      expect(await manager.system(agentToolDefinition("chromium"))).toBeNull();
    });

    it("reports the running Node.js", async () => {
      const { manager } = build();
      expect(await manager.system(agentToolDefinition("node"))).toEqual({
        file: process.execPath,
        source: "system",
        release: null,
        version: process.versions.node,
      });
    });

    it("accepts bubblewrap only when it is executable", async () => {
      const { manager } = build();
      fileSystem.access.mockResolvedValueOnce(undefined);
      expect(await manager.system(agentToolDefinition("bubblewrap"))).toEqual({
        file: "/usr/bin/bwrap",
        source: "system",
        version: null,
        release: null,
      });
      fileSystem.access.mockRejectedValueOnce(new Error("missing"));
      expect(
        await manager.system(agentToolDefinition("bubblewrap")),
      ).toBeNull();
    });

    it("returns nothing when the locator finds no file", async () => {
      const { manager } = build();
      locate.mockResolvedValue({ path: null });
      expect(await manager.system(agentToolDefinition("codex"))).toBeNull();
    });

    it("trusts a located file outside the home directory", async () => {
      const { manager } = build();
      locate.mockResolvedValue({ path: "/opt/codex" });
      expect(await manager.system(agentToolDefinition("codex"))).toEqual({
        file: "/opt/codex",
        source: "system",
        release: null,
        version: null,
      });
    });

    it("trusts a home file beside the running Node.js or in its global modules", async () => {
      const { manager } = build();
      fileSystem.homedir.mockReturnValue("/");
      const bin = path.dirname(process.execPath);
      for (const file of [
        path.join(bin, "codex"),
        path.join(path.dirname(bin), "lib", "node_modules", "x", "codex"),
      ]) {
        locate.mockResolvedValue({ path: file });
        expect((await manager.system(agentToolDefinition("codex")))?.file).toBe(
          file,
        );
      }
    });

    it("refuses a file in the home directory elsewhere", async () => {
      const { manager } = build();
      fileSystem.homedir.mockReturnValue("/");
      locate.mockResolvedValue({ path: "/elsewhere/codex" });
      expect(await manager.system(agentToolDefinition("codex"))).toBeNull();
    });
  });

  describe("resolve", () => {
    it("prefers the managed generation", async () => {
      const { manager, installer } = build();
      const managed = { file: "/managed", source: "managed" };
      manager.files.current.mockResolvedValue(managed);
      expect(await installer.resolve("claude")).toBe(managed);
    });

    it("falls back to the system location", async () => {
      const { manager, installer } = build();
      manager.files.current.mockResolvedValue(null);
      locate.mockResolvedValue({ path: "/opt/claude" });
      expect((await installer.resolve("claude"))?.file).toBe("/opt/claude");
    });
  });
});
