import { expect, it, vi } from "vitest";

import { createAgentShellLauncher } from "./AgentShellLauncher";

import type { CliNativeHost } from "@/backend/agents/cli/CliNativeHost";

const { logCaughtError, readNativeHost } = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
  readNativeHost: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError }));
vi.mock("@/backend/agents/cli/CliNativeHost", () => ({ readNativeHost }));

const host: CliNativeHost = {
  account: "agent",
  home: "/home/agent",
  environment: { PATH: "/usr/bin", HOME: "/other" },
};

it("starts a command with the login environment and reads the host once", async () => {
  const read = vi.fn(async () => host);
  const launcher = createAgentShellLauncher({ host: read });
  const expected = {
    file: "/bin/sh",
    args: ["-c", "ls"],
    cwd: "/work",
    env: { PATH: "/usr/bin", HOME: "/home/agent" },
  };
  await expect(launcher("ls", "/work")).resolves.toEqual(expected);
  await launcher("ls", "/work");
  expect(read).toHaveBeenCalledTimes(1);
});

it("answers null and logs when the host cannot be read", async () => {
  const failure = new Error("no login shell");
  const launcher = createAgentShellLauncher({
    host: vi.fn(async () => {
      throw failure;
    }),
  });
  await expect(launcher("ls", "/work")).resolves.toBeNull();
  expect(logCaughtError).toHaveBeenCalledWith("AgentShellLauncher", failure);
});

it("reads the native host by default with an abort signal", async () => {
  readNativeHost.mockResolvedValue(host);
  const launcher = createAgentShellLauncher();
  await launcher("ls", "/work");
  expect(readNativeHost).toHaveBeenCalledWith("/work", expect.any(AbortSignal));
});
