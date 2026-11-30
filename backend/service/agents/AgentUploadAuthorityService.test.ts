import { describe, expect, it, vi } from "vitest";

import { AgentUploadAuthorityService } from "./AgentUploadAuthorityService";

import type { AgentRunCredentialService } from "@/backend/service/mcp/AgentRunCredentialService";

function service(identity: unknown): AgentUploadAuthorityService {
  const runs = {
    verifyHash: vi.fn(async () => identity),
  } as unknown as AgentRunCredentialService;
  return new AgentUploadAuthorityService(runs);
}

describe("AgentUploadAuthorityService", () => {
  it("returns the identity of a valid credential", async () => {
    const identity = { userId: "u1" };
    await expect(service(identity).verify("hash")).resolves.toBe(identity);
  });

  it("rejects a revoked credential", async () => {
    await expect(service(null).verify("hash")).rejects.toMatchObject({
      code: "invalid_token",
    });
  });
});
