import { describe, expect, it, vi } from "vitest";

import { AgentConnectionScopeRepository } from "@/backend/database/repositories/agent/AgentConnectionScopeRepository";

import { ACCOUNT, fakeOf } from "./AgentAvailabilityTestFixture";
import { QuotaConnectionAccess } from "./QuotaConnectionAccess";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentConnectionScope } from "@/definition/AgentConnectionScope";
import type { AgentProviderId } from "@/definition/AgentConnection";
import type { AccountAccess } from "@/definition/Authorization";

function record(
  id: string,
  provider: AgentProviderId,
  isActive: boolean,
): AgentConnectionRecord {
  return {
    isActive,
    id,
    name: `Name ${id}`,
    provider,
    hasApiKey: false,
    testModel: null,
    reasoningEffort: null,
    cliLoggedInAt: null,
    cliAccountLabel: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function account(userId: string, isActive: boolean): AccountAccess {
  return { ...ACCOUNT, userId, isActive };
}

const CLAUDE: AgentProviderId = "claude_code";
const GLOBAL: AgentConnectionScope = { mode: "global", targets: [] };

function accessWith(options: {
  readonly connections: AgentConnectionRecord[];
  readonly scopes: Record<string, AgentConnectionScope>;
  readonly accounts: AccountAccess[];
}): QuotaConnectionAccess {
  const find = vi.fn((id: string) =>
    Promise.resolve(
      options.connections.find((entry) => entry.id === id) ?? null,
    ),
  );
  const scopeFind = (id: string): Promise<AgentConnectionScope | null> =>
    Promise.resolve(options.scopes[id] ?? null);
  return new QuotaConnectionAccess({
    connections: {
      list: () => Promise.resolve(options.connections),
      find,
      scopes: () => fakeOf(AgentConnectionScopeRepository, { find: scopeFind }),
    },
    authorization: {
      snapshot: () =>
        Promise.resolve({
          roles: [],
          departments: [],
          accounts: options.accounts,
        }),
    },
    groups: { findIdsByMember: () => Promise.resolve(["g1"]) },
  });
}

describe("QuotaConnectionAccess", () => {
  const connections = [
    record("a", "claude_code", true),
    record("b", "claude_code", false),
    record("c", "codex_cli", true),
    record("d", "claude_code", true),
    record("e", "claude_code", true),
  ];
  const scopes: Record<string, AgentConnectionScope> = {
    a: GLOBAL,
    b: GLOBAL,
    c: GLOBAL,
    d: { mode: "restricted", targets: [{ kind: "group", targetId: "g1" }] },
    e: { mode: "restricted", targets: [] },
  };

  it("lists active connections of the provider within the scope", async () => {
    const access = accessWith({
      connections,
      scopes,
      accounts: [account("u", true)],
    });

    const usable = await access.usableFor("u", CLAUDE);

    expect(usable.map((entry) => entry.id)).toEqual(["a", "d"]);
  });

  it("limits the answer to one connection", async () => {
    const access = accessWith({
      connections,
      scopes,
      accounts: [account("u", true)],
    });

    expect(
      (await access.usableFor("u", CLAUDE, "d")).map((entry) => entry.id),
    ).toEqual(["d"]);
    expect(await access.usableFor("u", CLAUDE, "missing")).toEqual([]);
  });

  it("drops a connection without a stored scope", async () => {
    const access = accessWith({
      connections,
      scopes: {},
      accounts: [account("u", true)],
    });

    expect(await access.usableFor("u", CLAUDE)).toEqual([]);
  });

  it("gives nothing to unknown or inactive accounts", async () => {
    const inactive = accessWith({
      connections,
      scopes,
      accounts: [account("u", false)],
    });
    const unknown = accessWith({ connections, scopes, accounts: [] });

    expect(await inactive.usableFor("u", CLAUDE)).toEqual([]);
    expect(await unknown.viewFor("u", CLAUDE)).toBeNull();
  });

  it("tells whether a person is an active administrator", async () => {
    const access = accessWith({
      connections,
      scopes,
      accounts: [
        { ...account("admin", true), isAdmin: true, mode: "admin" },
        account("user", true),
        { ...account("gone", false), isAdmin: true, mode: "admin" },
      ],
    });

    expect(await access.isAdministrator("admin")).toBe(true);
    expect(await access.isAdministrator("user")).toBe(false);
    expect(await access.isAdministrator("gone")).toBe(false);
    expect(await access.isAdministrator("unknown")).toBe(false);
  });
});
