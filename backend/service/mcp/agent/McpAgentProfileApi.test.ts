import { describe, expect, it, vi } from "vitest";

import { McpAgentProfileApi, profileFailure } from "./McpAgentProfileApi";

import { AgentProfileError } from "@/backend/error/AgentProfileError";

import type { McpAgentProfileDependencies } from "./McpAgentProfileApi";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function api(credentials: object | null): {
  api: McpAgentProfileApi;
  forChannel: ReturnType<typeof vi.fn>;
} {
  const forChannel = vi.fn(() => "mcp-profiles");
  const dependencies = stub<McpAgentProfileDependencies>({
    devices: { authenticate: async () => ({ account: { username: "ada" } }) },
    accounts: { findCredentialsByUsername: async () => credentials },
    profiles: { forChannel },
  });
  return { api: new McpAgentProfileApi(dependencies), forChannel };
}

describe("McpAgentProfileApi", () => {
  it("binds the profile reads to the mcp channel", () => {
    const { api: built, forChannel } = api(null);
    expect(forChannel).toHaveBeenCalledWith("mcp");
    expect(stub<string>(built.profiles)).toBe("mcp-profiles");
  });

  it("authenticates an active account", async () => {
    const { api: built } = api({ user: { id: "u1", isActive: true } });
    await expect(built.authenticate("Bearer x")).resolves.toEqual({
      userId: "u1",
    });
  });

  it("refuses a missing or deactivated account", async () => {
    for (const credentials of [null, { user: { id: "u", isActive: false } }])
      await expect(
        api(credentials).api.authenticate("Bearer x"),
      ).rejects.toMatchObject({ code: "invalid_token" });
  });
});

describe("profileFailure", () => {
  it("translates profile errors with and without a reason", () => {
    expect(profileFailure(new AgentProfileError("forbidden"))).toEqual({
      status: 403,
      body: { error: "forbidden" },
    });
    expect(
      profileFailure(new AgentProfileError("invalid_request", "limit")),
    ).toEqual({
      status: 400,
      body: { error: "invalid_request", reason: "limit" },
    });
  });

  it("ignores other failures", () => {
    expect(profileFailure(new Error("x"))).toBeNull();
  });
});
