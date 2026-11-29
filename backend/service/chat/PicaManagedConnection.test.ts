import { expect, it, vi } from "vitest";

import { picaManagedConnectionCheck } from "./PicaManagedConnection";

import type { AgentProviderId } from "@/definition/AgentConnection";
import type { ResolvedAgentAssignment } from "@/backend/service/agents/AgentAssignmentResolution";

const guard = vi.hoisted(() => ({ find: vi.fn() }));
const logDiagnostic = vi.hoisted(() => vi.fn());

vi.mock("@/backend/agents/acp/CodexAcpConfigurationGuard", () => ({
  findUnmanagedCodexHomeConfiguration: guard.find,
}));
vi.mock("@/backend/logging/Logger", () => ({ logDiagnostic }));

function assignmentOf(provider: AgentProviderId): ResolvedAgentAssignment {
  return {
    connection: {
      id: "c1",
      provider,
      name: "Connection",
      isActive: true,
      hasApiKey: false,
      testModel: null,
      reasoningEffort: null,
      cliLoggedInAt: null,
      cliAccountLabel: null,
      updatedAt: "2026-01-01",
    },
    model: "model",
    reasoningEffort: null,
  };
}

function checkOf(): {
  check: ReturnType<typeof picaManagedConnectionCheck>;
  paths: ReturnType<typeof vi.fn>;
} {
  const paths = vi.fn(() => ({
    root: "/home",
    home: "/home",
    work: "/home/work",
    config: "/home/config.toml",
  }));
  const check = picaManagedConnectionCheck({ paths });
  return { check, paths };
}

it("ignores connections that are not Codex", async () => {
  const { check, paths } = checkOf();

  await expect(check(assignmentOf("claude_code"))).resolves.toBeUndefined();
  expect(paths).not.toHaveBeenCalled();
});

it("accepts a Codex connection without a foreign configuration", async () => {
  guard.find.mockResolvedValueOnce(null);
  const { check } = checkOf();

  await expect(check(assignmentOf("codex_cli"))).resolves.toBeUndefined();
  expect(guard.find).toHaveBeenCalledWith("/home/config.toml");
});

it("refuses a Codex connection with a foreign configuration", async () => {
  guard.find.mockResolvedValueOnce("config.toml");
  const { check } = checkOf();

  await expect(check(assignmentOf("codex_cli"))).rejects.toThrow(
    "picaCodexConfigurationUnmanaged",
  );
  expect(logDiagnostic).toHaveBeenCalledWith(
    "PicaManagedConnection",
    "warn",
    expect.stringContaining("config.toml"),
  );
});
