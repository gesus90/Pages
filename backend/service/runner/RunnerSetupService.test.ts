import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import { setupScript } from "./RunnerArtifact";
import { RunnerSetupService } from "./RunnerSetupService";
import type { Mock } from "vitest";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./RunnerArtifact", () => ({
  // Large enough for three transfer parts.
  setupScript: "# Pages delivers this file\n".concat(
    "echo ok\n".repeat(12_500),
  ),
}));

const SCRIPT = setupScript;
const SHA256 = createHash("sha256").update(SCRIPT).digest("hex");

interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
}

type Run = (command: string, timeout: number) => Promise<RunResult>;

interface Harness {
  readonly service: RunnerSetupService;
  readonly runCommand: Mock<Run>;
  readonly runners: Record<string, Mock>;
  readonly connections: Record<string, Mock>;
}

function build(directory?: string, run?: Run): Harness {
  const runCommand = vi.fn<Run>(
    run ?? (async () => ({ exitCode: 0, stdout: `${SHA256}\n` })),
  );
  const runners = { requireSetup: vi.fn().mockResolvedValue(undefined) };
  const connections = {
    scope: vi
      .fn()
      .mockResolvedValue({ canManage: true, connections: [{ id: "c" }] }),
    requireUsable: vi.fn().mockResolvedValue({ revision: 1 }),
    requireSetup: vi.fn().mockResolvedValue(undefined),
  };
  const sessions = { session: vi.fn(() => ({ run: runCommand })) };
  const service = new RunnerSetupService({
    runners,
    connections,
    sessions,
    directory,
  } as unknown as ConstructorParameters<typeof RunnerSetupService>[0]);
  return { service, runCommand, runners, connections };
}

beforeEach(() => {
  vi.mocked(logCaughtError).mockClear();
});

describe("RunnerSetupService construction", () => {
  it("rejects an unsafe directory", () => {
    expect(() => build("../etc")).toThrow("Invalid runner setup directory");
  });

  it("exposes the script and launch command", () => {
    expect(build().service.script()).toBe(SCRIPT);
    expect(build().service.launchCommand()).toBe(
      'PAGES_SETUP_PROGRESS=1 exec "$HOME"/pages_setup.sh',
    );
    expect(build("setup").service.launchCommand()).toBe(
      'PAGES_SETUP_PROGRESS=1 exec "$HOME"/setup/pages_setup.sh',
    );
  });
});

describe("RunnerSetupService.connect", () => {
  it("requires an administrator with access to the connection", async () => {
    const denied = build();
    denied.connections.scope.mockResolvedValue({
      canManage: false,
      connections: [{ id: "c" }],
    });
    await expect(denied.service.connect("u", "c")).rejects.toThrow(
      "Runner administration required",
    );
    const foreign = build();
    await expect(foreign.service.connect("u", "other")).rejects.toThrow(
      "Runner administration required",
    );
  });

  it("opens the transport and reports an unavailable connection", async () => {
    const ok = build();
    await expect(ok.service.connect("u", "c")).resolves.toBeUndefined();
    expect(ok.runCommand).toHaveBeenCalledWith("true", 15_000);
    const down = build(undefined, async () => ({ exitCode: 255, stdout: "" }));
    await expect(down.service.connect("u", "c")).rejects.toThrow(
      "SSH connection unavailable",
    );
  });
});

describe("RunnerSetupService.transfer", () => {
  it("transfers in parts, verifies and returns the default location", async () => {
    const { service, runCommand, runners } = build();
    await expect(service.transfer("u", "c")).resolves.toEqual({
      path: "~/pages_setup.sh",
      sha256: SHA256,
    });
    expect(runners.requireSetup).toHaveBeenCalledWith("u", "c");
    const commands = runCommand.mock.calls.map(([command]) => command);
    // Three appends, one verification, one cleanup.
    expect(commands).toHaveLength(5);
    expect(commands[0]).toContain('> "$upload"');
    expect(commands[0]).not.toContain('>> "$upload"');
    expect(commands[1]).toContain('>> "$upload"');
    expect(commands[3]).toContain("base64 -d");
    expect(commands[4]).toContain("rm -f");
  });

  it("returns a location below the configured directory", async () => {
    const { service } = build("setup");
    await expect(service.transfer("u", "c")).resolves.toMatchObject({
      path: "~/setup/pages_setup.sh",
    });
  });

  it("fails when a part cannot be appended and still cleans up", async () => {
    const { service, runCommand } = build(undefined, async () => ({
      exitCode: 1,
      stdout: "",
    }));
    await expect(service.transfer("u", "c")).rejects.toThrow(
      "Setup transfer failed",
    );
    expect(runCommand).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a failing exit code", { exitCode: 1, stdout: SHA256 }],
    ["another digest", { exitCode: 0, stdout: "wrong" }],
  ])("fails verification with %s", async (label, final) => {
    let calls = 0;
    const { service } = build(undefined, async () => {
      calls += 1;
      return calls === 4 ? final : { exitCode: 0, stdout: "" };
    });
    await expect(service.transfer("u", "c")).rejects.toThrow(
      "Setup transfer or verification failed",
    );
  });

  it("logs a failing cleanup without hiding the outcome", async () => {
    let calls = 0;
    const { service } = build(undefined, async () => {
      calls += 1;
      if (calls === 5) throw new Error("gone");
      return { exitCode: 0, stdout: `${SHA256}\n` };
    });
    await expect(service.transfer("u", "c")).resolves.toMatchObject({
      sha256: SHA256,
    });
    expect(logCaughtError).toHaveBeenCalledWith(
      "RunnerSetupService",
      expect.any(Error),
    );
  });

  it("rejects a configuration change during the transfer", async () => {
    const { service, connections } = build();
    connections.requireUsable
      .mockResolvedValueOnce({ revision: 1 })
      .mockResolvedValueOnce({ revision: 2 });
    await expect(service.transfer("u", "c")).rejects.toThrow(
      "SSH configuration changed during transfer",
    );
  });
});

describe("RunnerSetupService.verify", () => {
  it("accepts the delivered file", async () => {
    const { service, connections, runCommand } = build();
    await expect(service.verify("u", "c")).resolves.toBeUndefined();
    expect(connections.requireSetup).toHaveBeenCalledWith("u", "c");
    expect(runCommand.mock.calls[0]?.[0]).toContain("bash -n");
  });

  it.each([
    ["a failing exit code", { exitCode: 1, stdout: SHA256 }],
    ["another digest", { exitCode: 0, stdout: "wrong" }],
  ])("rejects %s", async (label, result) => {
    const { service } = build(undefined, async () => result);
    await expect(service.verify("u", "c")).rejects.toMatchObject({
      code: "remote_setup_failed",
    });
  });
});

describe("RunnerSetupService.makeExecutable", () => {
  it("restricts the file to its owner", async () => {
    const { service, runCommand } = build("setup");
    await service.makeExecutable("u", "c");
    expect(runCommand.mock.calls[0]?.[0]).toContain("chmod u=rwx,go=");
    expect(runCommand.mock.calls[0]?.[0]).toContain("setup/pages_setup.sh");
  });

  it("fails when the mode cannot be set", async () => {
    const { service } = build(undefined, async () => ({
      exitCode: 1,
      stdout: "",
    }));
    await expect(service.makeExecutable("u", "c")).rejects.toMatchObject({
      code: "remote_setup_failed",
    });
  });
});
