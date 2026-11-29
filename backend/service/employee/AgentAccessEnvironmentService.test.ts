import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentAccessEnvironmentService } from "./AgentAccessEnvironmentService";

import type { AgentAccessEnvironmentDependencies } from "./AgentAccessEnvironmentService";

const server = { name: "files" };

function createDependencies(
  overrides: Partial<AgentAccessEnvironmentDependencies> = {},
): AgentAccessEnvironmentDependencies {
  return {
    isIsolationAvailable: vi.fn(async () => true),
    isNativeHostAvailable: vi.fn(async () => false),
    mcp: {
      servers: vi.fn(async () => [
        { summary: { name: "files" }, server },
      ]) as never,
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

it("probes the isolation once a minute", async () => {
  const dependencies = createDependencies();
  const service = new AgentAccessEnvironmentService(dependencies);

  expect(await service.isIsolationAvailable()).toBe(true);
  expect(await service.isIsolationAvailable()).toBe(true);
  expect(dependencies.isIsolationAvailable).toHaveBeenCalledTimes(1);

  vi.advanceTimersByTime(60_000);
  await service.isIsolationAvailable();

  expect(dependencies.isIsolationAvailable).toHaveBeenCalledTimes(2);
});

it("probes the native host once a minute", async () => {
  const dependencies = createDependencies();
  const service = new AgentAccessEnvironmentService(dependencies);

  expect(await service.isNativeHostAvailable()).toBe(false);
  await service.isNativeHostAvailable();

  expect(dependencies.isNativeHostAvailable).toHaveBeenCalledTimes(1);
});

it("counts the native host as available without a probe", async () => {
  const service = new AgentAccessEnvironmentService(
    createDependencies({ isNativeHostAvailable: undefined }),
  );

  expect(await service.isNativeHostAvailable()).toBe(true);
});

it("describes the environment with server summaries only", async () => {
  const service = new AgentAccessEnvironmentService(createDependencies());

  expect(await service.environment("claude_code")).toEqual({
    isIsolationAvailable: true,
    isNativeHostAvailable: false,
    mcpServers: [{ name: "files" }],
  });
});

it("hands no host server to an access level without a mode", async () => {
  const dependencies = createDependencies();
  const service = new AgentAccessEnvironmentService(dependencies);

  expect(await service.chatServers("claude_code", "workspace")).toEqual([]);
  expect(dependencies.mcp.servers).not.toHaveBeenCalled();
});

it("hands no host server to the read-only mode", async () => {
  const service = new AgentAccessEnvironmentService(createDependencies());

  expect(await service.chatServers("claude_code", "read_only")).toEqual([]);
});

it("leaves the servers to a CLI that reads its own configuration", async () => {
  const service = new AgentAccessEnvironmentService(createDependencies());

  expect(await service.chatServers("opencode", "yolo")).toEqual([]);
});

it("hands the host servers to a YOLO session", async () => {
  const service = new AgentAccessEnvironmentService(createDependencies());

  expect(await service.chatServers("claude_code", "yolo")).toEqual([server]);
});
