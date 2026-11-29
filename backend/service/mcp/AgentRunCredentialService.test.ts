import { describe, expect, it, vi } from "vitest";

import { AgentRunCredentialService } from "./AgentRunCredentialService";

import type { AgentRunCredentialRepository } from "@/backend/database/repositories/mcp/AgentRunCredentialRepository";
import type {
  AgentIdentity,
  AgentRunScope,
} from "@/definition/McpAuthorization";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const scope = stub<AgentRunScope>({ reach: "read", operations: [] });
const identity: AgentIdentity = {
  userId: "u",
  isAdmin: false,
  permissions: [],
};

function repositoryDouble(stored: object | null): {
  repository: AgentRunCredentialRepository;
  insert: ReturnType<typeof vi.fn>;
  revoke: ReturnType<typeof vi.fn>;
} {
  const insert = vi.fn(async () => undefined);
  const revoke = vi.fn(async () => 3);
  return {
    repository: stub({ insert, revoke, findValid: async () => stored }),
    insert,
    revoke,
  };
}

describe("AgentRunCredentialService", () => {
  it("issues a credential with a bounded or unbounded lifetime", async () => {
    const { repository, insert } = repositoryDouble(null);
    const service = new AgentRunCredentialService(repository);
    const bounded = await service.issue("u", scope, 1000);
    expect(bounded.token).toHaveLength(43);
    expect(bounded.expiresAt).toBeLessThan(Number.MAX_SAFE_INTEGER);
    const forever = await service.issue("u", scope, 0);
    expect(forever.expiresAt).toBe(Number.MAX_SAFE_INTEGER);
    expect(insert).toHaveBeenCalledTimes(2);
  });

  it("refuses a token with a NUL character", async () => {
    const { repository } = repositoryDouble({ userId: "u", scope });
    const service = new AgentRunCredentialService(repository, {
      verify: async () => identity,
    });
    await expect(service.verify("a\u0000b")).resolves.toBeNull();
  });

  it("verifies only with an identity service and a valid credential", async () => {
    const stored = { userId: "u", scope };
    const withoutIdentities = new AgentRunCredentialService(
      repositoryDouble(stored).repository,
    );
    await expect(withoutIdentities.verify("token")).resolves.toBeNull();
    const unknown = new AgentRunCredentialService(
      repositoryDouble(null).repository,
      { verify: async () => identity },
    );
    await expect(unknown.verify("token")).resolves.toBeNull();
    const valid = new AgentRunCredentialService(
      repositoryDouble(stored).repository,
      { verify: async () => identity },
    );
    await expect(valid.verify("token")).resolves.toEqual({
      ...identity,
      run: scope,
    });
  });

  it("revokes the credentials of a node or a run", async () => {
    const { repository, revoke } = repositoryDouble(null);
    const service = new AgentRunCredentialService(repository);
    await expect(service.revoke("run", null)).resolves.toBe(3);
    expect(revoke).toHaveBeenCalledWith("run", null, expect.any(Number));
  });
});
