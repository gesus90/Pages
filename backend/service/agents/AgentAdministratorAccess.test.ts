import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";

import { requireAgentAdministratorActor } from "./AgentAdministratorAccess";

import type { DatabaseTransaction } from "@/backend/database/Database";

const state = vi.hoisted(() => ({
  user: undefined as
    undefined | { isActive: boolean; mustChangePassword: boolean },
  isAdministrator: true,
  policyActor: [] as string[],
}));

vi.mock("@/backend/database/repositories/AuthorizationRepository", () => ({
  AuthorizationRepository: class {
    /** Stub of the user lookup. */
    public users(): { findById: () => Promise<unknown> } {
      return { findById: async () => state.user };
    }
    /** Stub of the snapshot read. */
    public async snapshot(): Promise<string> {
      return "snapshot";
    }
  },
}));
vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    public constructor(actor: string) {
      state.policyActor.push(actor);
    }
    /** Stub of the administrator decision. */
    public isAdministrator(): boolean {
      return state.isAdministrator;
    }
  },
}));
vi.mock("../AdministrationAccess", () => ({
  activeAccount: () => "account",
}));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: () => "scope",
}));

const database = {} as unknown as DatabaseTransaction;

beforeEach(() => {
  state.user = { isActive: true, mustChangePassword: false };
  state.isAdministrator = true;
  state.policyActor = [];
});

describe("requireAgentAdministratorActor", () => {
  it("returns the actor and snapshot of an administrator", async () => {
    const result = await requireAgentAdministratorActor(database, "u", "chat");
    expect(result.actor).toBe(state.user);
    expect(result.snapshot).toBe("snapshot");
    expect(state.policyActor).toEqual(["ui"]);
    await requireAgentAdministratorActor(database, "u", "mcp");
    expect(state.policyActor).toEqual(["ui", "mcp"]);
  });

  it("rejects missing, inactive and password-bound accounts", async () => {
    state.user = undefined;
    await expect(
      requireAgentAdministratorActor(database, "u", "mcp"),
    ).rejects.toThrow(McpAuthorizationError);
    state.user = { isActive: false, mustChangePassword: false };
    await expect(
      requireAgentAdministratorActor(database, "u", "mcp"),
    ).rejects.toThrow(McpAuthorizationError);
    state.user = { isActive: true, mustChangePassword: true };
    await expect(
      requireAgentAdministratorActor(database, "u", "mcp"),
    ).rejects.toThrow(McpAuthorizationError);
  });

  it("forbids anyone but an administrator", async () => {
    state.isAdministrator = false;
    await expect(
      requireAgentAdministratorActor(database, "u", "mcp"),
    ).rejects.toThrow(AgentOperationError);
  });
});
