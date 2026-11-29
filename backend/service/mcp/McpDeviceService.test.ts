import { describe, expect, it, vi } from "vitest";

import { McpDeviceService } from "./McpDeviceService";

import { createAgentCredential } from "@/backend/security/AgentCredential";
import { hashMcpDeviceValue } from "@/backend/security/McpDeviceCredential";

import type { McpDeviceRepository } from "@/backend/database/repositories/mcp/McpDeviceRepository";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const token = createAgentCredential();
const device = {
  id: "d1",
  name: "Laptop",
  pairedAt: 1000,
  displayName: "Ada",
  username: "ada",
};

describe("McpDeviceService", () => {
  it("authenticates a bearer token and notes its use", async () => {
    const touchByTokenHash = vi.fn(async () => device);
    const service = new McpDeviceService(
      stub<McpDeviceRepository>({ touchByTokenHash }),
      () => 55,
    );
    const identity = await service.authenticate(`Bearer ${token}`);
    expect(identity).toMatchObject({
      deviceId: "d1",
      deviceName: "Laptop",
      pairedAt: 1000,
      account: { displayName: "Ada", username: "ada" },
    });
    expect(touchByTokenHash).toHaveBeenCalledWith(
      hashMcpDeviceValue("token", token),
      55,
    );
  });

  it("refuses a missing, malformed or unknown token", async () => {
    const service = new McpDeviceService(
      stub<McpDeviceRepository>({ touchByTokenHash: async () => null }),
    );
    for (const header of [null, "Bearer short", `Bearer ${token}`]) {
      await expect(service.authenticate(header)).rejects.toMatchObject({
        code: "invalid_token",
        status: 401,
      });
    }
  });

  it("unpairs the machine of a valid token", async () => {
    const revokeByTokenHash = vi.fn(async () => true);
    const service = new McpDeviceService(
      stub<McpDeviceRepository>({
        touchByTokenHash: async () => device,
        revokeByTokenHash,
      }),
      () => 7,
    );
    await service.unpair(`Bearer ${token}`);
    expect(revokeByTokenHash).toHaveBeenCalledWith(
      hashMcpDeviceValue("token", token),
      7,
    );
  });

  it("fails an unpairing that no longer revokes anything", async () => {
    const service = new McpDeviceService(
      stub<McpDeviceRepository>({
        touchByTokenHash: async () => device,
        revokeByTokenHash: async () => false,
      }),
    );
    await expect(service.unpair(`Bearer ${token}`)).rejects.toMatchObject({
      code: "invalid_token",
    });
  });

  it("lists devices and revokes one for a user", async () => {
    const revokeForUser = vi.fn(async () => true);
    const service = new McpDeviceService(
      stub<McpDeviceRepository>({
        listForUser: async () => [
          {
            id: "a",
            name: "A",
            clientVersion: "1",
            pairedAt: 0,
            lastUsedAt: null,
          },
          {
            id: "b",
            name: "B",
            clientVersion: "2",
            pairedAt: 0,
            lastUsedAt: 1000,
          },
        ],
        revokeForUser,
      }),
      () => 9,
    );
    const views = await service.list("u");
    expect(views[0]?.lastUsedAt).toBeNull();
    expect(views[1]?.lastUsedAt).toBe("1970-01-01T00:00:01.000Z");
    await expect(service.revoke("u", "a")).resolves.toBe(true);
    expect(revokeForUser).toHaveBeenCalledWith("a", "u", 9);
  });

  it("uses the real clock by default", async () => {
    const touchByTokenHash = vi.fn(async () => device);
    const service = new McpDeviceService(
      stub<McpDeviceRepository>({ touchByTokenHash }),
    );
    await service.authenticate(`Bearer ${token}`);
    expect(touchByTokenHash).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Number),
    );
  });
});
