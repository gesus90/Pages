import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentToolLocation } from "./AgentToolContracts";
import { agentToolDefinition } from "./AgentToolRegistry";
import {
  INSTALLER_HOME,
  candidateLocation,
  installerFixture,
  installerRelease,
  processResult,
} from "./AgentToolInstallerTestFixture";

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  installRuntimeArchive: vi.fn(),
  installAntigravityRelease: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  readFile: mocks.readFile,
  realpath: vi.fn(),
  symlink: vi.fn(),
  writeFile: mocks.writeFile,
}));
vi.mock("./AgentToolArchive", () => ({
  installRuntimeArchive: mocks.installRuntimeArchive,
}));
vi.mock("./AntigravityRelease", () => ({
  installAntigravityRelease: mocks.installAntigravityRelease,
}));
vi.mock("./AgentToolRunFiles", () => ({
  AgentToolRunFiles: vi.fn(function runFilesDouble() {
    return {
      install: (operation: () => Promise<void>): Promise<void> => operation(),
      temporary: <Result>(
        operation: (directory: string) => Promise<Result>,
      ): Promise<Result> => operation("/scratch"),
    };
  }),
}));

const signal = new AbortController().signal;

function writtenManifest(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(
    String(mocks.writeFile.mock.calls[0]?.[1]),
  );
  return typeof parsed === "object" && parsed !== null
    ? Object.fromEntries(Object.entries(parsed))
    : {};
}

function managedLocation(version: string | null): AgentToolLocation {
  return { file: "f", source: "managed", release: null, version };
}

function lockOf(entry: unknown): string {
  return JSON.stringify({ packages: { "node_modules/@openai/codex": entry } });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(process, "getuid").mockReturnValue(1000);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AgentToolInstaller guards", () => {
  const codex = agentToolDefinition("codex");

  it("stops when the signal is aborted", async () => {
    const { installer } = installerFixture();
    const controller = new AbortController();
    controller.abort();
    await expect(
      installer.install(codex, candidateLocation(), null, controller.signal),
    ).rejects.toThrow();
  });

  it("requires a managed release directory", async () => {
    const { installer } = installerFixture();
    await expect(
      installer.install(
        codex,
        candidateLocation({ release: null }),
        null,
        signal,
      ),
    ).rejects.toThrow("Missing managed release");
  });

  it("refuses to run as root", async () => {
    vi.spyOn(process, "getuid").mockReturnValue(0);
    const { installer, run } = installerFixture();
    await expect(
      installer.install(codex, candidateLocation(), null, signal),
    ).rejects.toMatchObject({ diagnostic: "root_not_allowed" });
    expect(run).not.toHaveBeenCalled();
  });

  it("works on a platform without user ids", async () => {
    const original = Object.getOwnPropertyDescriptor(process, "getuid");
    Object.defineProperty(process, "getuid", {
      value: undefined,
      configurable: true,
    });
    try {
      const { installer } = installerFixture();
      await expect(
        installer.install(
          agentToolDefinition("bubblewrap"),
          candidateLocation(),
          null,
          signal,
        ),
      ).rejects.toThrow("Host provisioning required");
    } finally {
      if (original) Object.defineProperty(process, "getuid", original);
    }
  });
});

describe("AgentToolInstaller archives", () => {
  it.each([
    { label: "no target", target: null },
    { label: "no address", target: installerRelease({ archiveUrl: null }) },
    {
      label: "no digest",
      target: installerRelease({ archiveUrl: "https://x/a", integrity: null }),
    },
  ])("rejects an official archive with $label", async ({ target }) => {
    const { installer } = installerFixture();
    await expect(
      installer.install(
        agentToolDefinition("node"),
        candidateLocation(),
        target,
        signal,
      ),
    ).rejects.toThrow("Unresolved official archive");
  });

  it("installs a runtime archive", async () => {
    const { installer, files } = installerFixture();
    const target = installerRelease({
      archiveUrl: "https://nodejs.org/a.tar.xz",
      integrity: "sha256:abc",
    });
    await installer.install(
      agentToolDefinition("node"),
      candidateLocation(),
      target,
      signal,
    );
    expect(mocks.installRuntimeArchive).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: "node",
        archiveUrl: "https://nodejs.org/a.tar.xz",
        digest: "sha256:abc",
        temporaryDirectory: "/scratch",
        files,
      }),
      signal,
    );
  });

  it("installs the official GitHub release", async () => {
    const { installer } = installerFixture();
    const tool = agentToolDefinition("antigravity_acp");
    const target = installerRelease({
      archiveUrl: "https://github.com/a",
      integrity: "sha256:abc",
    });
    await installer.install(tool, candidateLocation(), target, signal);
    expect(mocks.installAntigravityRelease).toHaveBeenCalledWith(
      expect.objectContaining({
        binary: tool.binary,
        member: tool.release?.kind === "github" ? tool.release.member : "",
      }),
      signal,
    );
  });
});

describe("AgentToolInstaller npm packages", () => {
  const codex = agentToolDefinition("codex");

  it("installs a package without isolating from integrity when none is known", async () => {
    const { installer, run } = installerFixture();
    await installer.install(
      codex,
      candidateLocation(),
      installerRelease({ integrity: null }),
      signal,
    );
    expect(mocks.writeFile).toHaveBeenCalledTimes(3);
    const manifest = writtenManifest();
    expect(manifest).toEqual({
      private: true,
      dependencies: { "@openai/codex": "1.2.3" },
      overrides: {},
    });
    expect(run.mock.calls[0]?.[0]).toMatchObject({
      file: "/usr/bin/npm",
      home: INSTALLER_HOME,
      stdin: "ignore",
      timeoutMs: 180_000,
      environment: {
        TMPDIR: "/scratch",
        npm_config_cache: "/root/npm-cache",
        npm_config_prefix: "/root/t/releases/g",
      },
    });
    expect(mocks.readFile).not.toHaveBeenCalled();
  });

  it("installs the reviewed version when no target is named", async () => {
    const { installer } = installerFixture();
    await installer.install(codex, candidateLocation(), null, signal);
    const manifest = writtenManifest();
    expect(manifest.dependencies).toEqual({ "@openai/codex": codex.version });
  });

  it("accepts a lock entry equal to the registry proof", async () => {
    mocks.readFile.mockResolvedValue(
      lockOf({ version: "1.2.3", integrity: "sha512-proof" }),
    );
    const { installer } = installerFixture();
    await installer.install(
      codex,
      candidateLocation(),
      installerRelease(),
      signal,
    );
    expect(mocks.readFile).toHaveBeenCalledWith(
      "/root/t/releases/g/package-lock.json",
      "utf8",
    );
  });

  it.each([
    { label: "a lock that is no object", lock: "null" },
    { label: "a lock without packages", lock: "{}" },
    { label: "packages that are no object", lock: '{"packages":1}' },
    { label: "a missing entry", lock: '{"packages":{}}' },
    { label: "an entry that is no object", lock: lockOf(1) },
    { label: "an entry without proof", lock: lockOf({}) },
    {
      label: "another version",
      lock: lockOf({ version: "9.9.9", integrity: "sha512-proof" }),
    },
    {
      label: "another integrity",
      lock: lockOf({ version: "1.2.3", integrity: "sha512-x" }),
    },
  ])("rejects $label", async ({ lock }) => {
    mocks.readFile.mockResolvedValue(lock);
    const { installer } = installerFixture();
    await expect(
      installer.install(codex, candidateLocation(), installerRelease(), signal),
    ).rejects.toMatchObject({ diagnostic: "integrity_failed" });
  });
});

describe("AgentToolInstaller npm failures", () => {
  const codex = agentToolDefinition("codex");

  it("needs a package name and a version", async () => {
    const { installer } = installerFixture();
    await expect(
      installer.install(
        agentToolDefinition("bubblewrap"),
        candidateLocation(),
        null,
        signal,
      ),
    ).rejects.toThrow("Host provisioning required");
  });

  it("needs npm", async () => {
    const { installer, locate } = installerFixture();
    locate.mockResolvedValue({ found: false, path: null });
    await expect(
      installer.install(codex, candidateLocation(), null, signal),
    ).rejects.toThrow("npm is unavailable");
  });

  it.each([
    { label: "a failing exit", result: processResult({ exitCode: 1 }) },
    {
      label: "an error code",
      result: processResult({ errorCode: "check_timeout" }),
    },
  ])("fails on $label of npm", async ({ result }) => {
    const { installer, run } = installerFixture();
    run.mockResolvedValue(result);
    await expect(
      installer.install(codex, candidateLocation(), null, signal),
    ).rejects.toThrow("Managed npm installation failed");
  });
});

describe("AgentToolInstaller adapter and setup", () => {
  it("pins the bundled CLI of an adapter to the combination's CLI version", async () => {
    const { installer, resolve } = installerFixture();
    await installer.install(
      agentToolDefinition("codex_acp"),
      candidateLocation(),
      installerRelease({ integrity: null, cliVersion: "0.9.0" }),
      signal,
    );
    const manifest = writtenManifest();
    expect(manifest.overrides).toEqual({ "@openai/codex": "0.9.0" });
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "the installed CLI",
      resolved: managedLocation("0.8.0"),
      overrides: { "@openai/codex": "0.8.0" },
    },
    { label: "no CLI", resolved: null, overrides: {} },
    {
      label: "a CLI without version",
      resolved: { ...managedLocation(null), source: "system" as const },
      overrides: {},
    },
  ])("pins to $label", async ({ resolved, overrides }) => {
    const { installer, resolve } = installerFixture();
    resolve.mockResolvedValue(resolved);
    await installer.install(
      agentToolDefinition("codex_acp"),
      candidateLocation(),
      installerRelease({ integrity: null }),
      signal,
    );
    const manifest = writtenManifest();
    expect(manifest.overrides).toEqual(overrides);
  });

  it.each([
    { id: "claude", script: "install.cjs" },
    { id: "opencode", script: "postinstall.mjs" },
  ] as const)("runs the approved setup of $id", async ({ id, script }) => {
    const { installer, run } = installerFixture();
    const tool = agentToolDefinition(id);
    await installer.install(
      tool,
      candidateLocation(),
      installerRelease({ integrity: null }),
      signal,
    );
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]?.[0]).toMatchObject({
      file: process.execPath,
      arguments: [
        `/root/t/releases/g/node_modules/${tool.packageName}/${script}`,
      ],
      workingDirectory: "/root/t/releases/g",
      timeoutMs: 60_000,
    });
  });
});

describe("AgentToolInstaller failed setup", () => {
  it("fails when the approved setup fails", async () => {
    const { installer, run } = installerFixture();
    run
      .mockResolvedValueOnce(processResult())
      .mockResolvedValueOnce(processResult({ exitCode: 2 }));
    await expect(
      installer.install(
        agentToolDefinition("claude"),
        candidateLocation(),
        installerRelease({ integrity: null }),
        signal,
      ),
    ).rejects.toThrow("Approved package setup failed");
  });

  it("fails when the approved setup reports an error code", async () => {
    const { installer, run } = installerFixture();
    run
      .mockResolvedValueOnce(processResult())
      .mockResolvedValueOnce(processResult({ errorCode: "check_timeout" }));
    await expect(
      installer.install(
        agentToolDefinition("claude"),
        candidateLocation(),
        installerRelease({ integrity: null }),
        signal,
      ),
    ).rejects.toThrow("Approved package setup failed");
  });
});
