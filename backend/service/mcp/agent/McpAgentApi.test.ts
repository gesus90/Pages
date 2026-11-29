import { describe, expect, it, vi } from "vitest";

import { McpAgentApi } from "./McpAgentApi";

import type { AgentDeletionService } from "@/backend/service/employee/AgentDeletionService";
import type { AgentEmployeeAdministration } from "@/backend/service/employee/AgentEmployeeAdministration";
import type { AgentTemplateService } from "@/backend/service/employee/AgentTemplateService";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function build(
  credentials: object | null,
  requireAdministrator = vi.fn(async () => undefined),
): McpAgentApi {
  const administration = stub<AgentEmployeeAdministration>({
    forChannel: () => ({ requireAdministrator }),
  });
  const templates = stub<AgentTemplateService>({ forChannel: () => ({}) });
  const deletions = stub<AgentDeletionService>({ forChannel: () => "mcp" });
  return new McpAgentApi(
    administration,
    {
      devices: {
        authenticate: async () => stub({ account: { username: "a" } }),
      },
      accounts: { findCredentialsByUsername: async () => stub(credentials) },
    },
    templates,
    deletions,
  );
}

describe("McpAgentApi", () => {
  it("puts the deletions on the mcp channel", () => {
    expect(stub<string>(build(null).deletions)).toBe("mcp");
  });

  it("authenticates and requires an administrator", async () => {
    const requireAdministrator = vi.fn(async () => undefined);
    const api = build(
      { user: { id: "u1", isActive: true } },
      requireAdministrator,
    );
    await expect(api.authenticate("Bearer x")).resolves.toEqual({
      userId: "u1",
    });
    expect(requireAdministrator).toHaveBeenCalledWith("u1");
  });

  it("refuses a missing or inactive account", async () => {
    for (const credentials of [null, { user: { id: "u", isActive: false } }])
      await expect(
        build(credentials).authenticateDeletion("Bearer x"),
      ).rejects.toMatchObject({ code: "invalid_token" });
  });
});
