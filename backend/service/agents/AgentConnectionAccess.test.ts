import { describe, expect, it, vi } from "vitest";

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { GLOBAL_CONNECTION_SCOPE } from "@/definition/AgentConnectionScope";

import {
  AgentConnectionAccess,
  canUseAgentConnection,
} from "./AgentConnectionAccess";

import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import type { UserGroupRepository } from "@/backend/database/repositories/UserGroupRepository";
import type { AgentConnectionScope } from "@/definition/AgentConnectionScope";
import type { AccountAccess } from "@/definition/Authorization";

function account(userId: string, isActive = true): AccountAccess {
  return {
    userId,
    role: null,
    isAdmin: false,
    mode: "role",
    firstName: "A",
    lastName: "B",
    isActive,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
  };
}

function connectionsWith(
  scope: AgentConnectionScope | null,
): AgentConnectionRepository {
  return {
    scopes: () => ({ find: async () => scope }),
  } as unknown as AgentConnectionRepository;
}

describe("canUseAgentConnection", () => {
  const viewer: AgentViewer = { actor: account("user"), groupIds: [] };

  it("refuses a missing connection", async () => {
    expect(
      await canUseAgentConnection(connectionsWith(null), viewer, "c"),
    ).toBe(false);
  });

  it("allows a global scope", async () => {
    expect(
      await canUseAgentConnection(
        connectionsWith(GLOBAL_CONNECTION_SCOPE),
        viewer,
        "c",
      ),
    ).toBe(true);
  });
});

describe("AgentConnectionAccess", () => {
  function access(options: {
    readonly accounts: readonly AccountAccess[];
    readonly scope: AgentConnectionScope | null;
    readonly budget?: { require(userId: string): Promise<void> };
  }): AgentConnectionAccess {
    return new AgentConnectionAccess({
      connections: connectionsWith(options.scope),
      authorization: {
        snapshot: async () => ({ accounts: options.accounts }),
      } as unknown as AuthorizationRepository,
      groups: {
        findIdsByMember: async () => ["group"],
      } as unknown as UserGroupRepository,
      claudeBudget: options.budget,
    });
  }

  it("lets an active person use a global connection", async () => {
    await expect(
      access({
        accounts: [account("user")],
        scope: GLOBAL_CONNECTION_SCOPE,
      }).requireUser("user", "c"),
    ).resolves.toBeUndefined();
  });

  it("matches a group target from the stored memberships", async () => {
    await expect(
      access({
        accounts: [account("user")],
        scope: {
          mode: "restricted",
          targets: [{ kind: "group", targetId: "group" }],
        },
      }).requireUser("user", "c"),
    ).resolves.toBeUndefined();
  });

  it("denies an unknown account, an excluded scope and a missing connection", async () => {
    await expect(
      access({ accounts: [], scope: GLOBAL_CONNECTION_SCOPE }).requireUser(
        "user",
        "c",
      ),
    ).rejects.toBeInstanceOf(AgentExecutionError);
    await expect(
      access({
        accounts: [account("user")],
        scope: {
          mode: "restricted",
          targets: [{ kind: "person", targetId: "other" }],
        },
      }).requireUser("user", "c"),
    ).rejects.toBeInstanceOf(AgentExecutionError);
    await expect(
      access({ accounts: [account("user")], scope: null }).requireUser(
        "user",
        "c",
      ),
    ).rejects.toBeInstanceOf(AgentExecutionError);
  });

  it("checks the optional Claude budget only when present", async () => {
    const budget = { require: vi.fn(async () => {}) };
    await access({ accounts: [], scope: null, budget }).requireClaudeBudget(
      "user",
    );
    expect(budget.require).toHaveBeenCalledWith("user");
    await expect(
      access({ accounts: [], scope: null }).requireClaudeBudget("user"),
    ).resolves.toBeUndefined();
  });
});
