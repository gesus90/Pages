import { describe, expect, it, vi } from "vitest";

import { McpConnectionService } from "./McpConnectionService";
import { McpWorkspaceApi } from "./McpWorkspaceApi";
import { McpWorkspaceService } from "./McpWorkspaceService";

import type { McpWorkspaceServices } from "./McpWorkspaceCatalog";

/** Passes a fixture object where a typed collaborator is expected. */
function double(value: unknown): never {
  return value as never;
}

function build(user: { id: string; isActive: boolean } | null): {
  api: McpWorkspaceApi;
  channels: string[];
} {
  const channels: string[] = [];
  const scoped = (name: string): { forChannel: ReturnType<typeof vi.fn> } => ({
    forChannel: vi.fn((channel: string) => {
      channels.push(`${name}:${channel}`);
      return { name };
    }),
  });
  const services = double({
    local: scoped("local"),
    remote: scoped("remote"),
    connections: scoped("connections"),
  }) as McpWorkspaceServices;
  const api = new McpWorkspaceApi(services, {
    devices: {
      authenticate: async () => double({ account: { username: "ann" } }),
    },
    accounts: {
      findCredentialsByUsername: async () =>
        user === null ? null : double({ user }),
    },
  });
  return { api, channels };
}

describe("McpWorkspaceApi", () => {
  it("runs every service on the mcp channel", () => {
    const { api, channels } = build(null);
    expect(channels).toEqual(["local:mcp", "remote:mcp", "connections:mcp"]);
    expect(api.workspaces).toBeInstanceOf(McpWorkspaceService);
    expect(api.connections).toBeInstanceOf(McpConnectionService);
  });

  it("names the account of an active paired machine", async () => {
    const { api } = build({ id: "u1", isActive: true });
    await expect(api.authenticate("Bearer x")).resolves.toEqual({
      userId: "u1",
    });
  });

  it("rejects a missing or deactivated account", async () => {
    await expect(build(null).api.authenticate("x")).rejects.toMatchObject({
      code: "invalid_token",
    });
    await expect(
      build({ id: "u1", isActive: false }).api.authenticate(null),
    ).rejects.toMatchObject({ code: "invalid_token" });
  });
});
