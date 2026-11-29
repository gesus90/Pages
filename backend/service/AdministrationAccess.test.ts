import { describe, expect, it, vi } from "vitest";

import {
  activeAccount,
  findAccount,
  requireAdministration,
  requireKnownDepartments,
  requireNoAgentScope,
  requireUniqueAdministrationName,
  validateAdministrationName,
} from "./AdministrationAccess";
import {
  account,
  administrator,
  DEPARTMENTS,
  errorCode,
} from "./AdministrationTestFixture";
import { AgentScopeInUseError } from "@/backend/error/AdministrationError";

import type {
  AuthorizationRepository,
  AuthorizationSnapshot,
} from "@/backend/database/repositories/AuthorizationRepository";

function snapshotOf(
  ...accounts: AuthorizationSnapshot["accounts"][number][]
): AuthorizationSnapshot {
  return { accounts, roles: [], departments: DEPARTMENTS };
}

function thrown(work: () => void): unknown {
  try {
    work();
  } catch (error: unknown) {
    return error;
  }
  return null;
}

describe("account lookup", () => {
  it("finds an account and rejects an unknown or inactive one", () => {
    const snapshot = snapshotOf(
      account("a"),
      account("gone", { isActive: false }),
    );

    expect(findAccount(snapshot, "a").userId).toBe("a");
    expect(errorCode(thrown(() => findAccount(snapshot, "x")))).toBe(
      "notFound",
    );
    expect(activeAccount(snapshot, "a").userId).toBe("a");
    expect(errorCode(thrown(() => activeAccount(snapshot, "gone")))).toBe(
      "forbidden",
    );
  });
});

describe("validation", () => {
  it("requires administration to be allowed", () => {
    expect(() => requireAdministration(true)).not.toThrow();
    expect(errorCode(thrown(() => requireAdministration(false)))).toBe(
      "forbidden",
    );
  });

  it("accepts bounded nonempty names only", () => {
    expect(() => validateAdministrationName("Name")).not.toThrow();
    expect(errorCode(thrown(() => validateAdministrationName("  ")))).toBe(
      "invalidInput",
    );
    expect(
      errorCode(thrown(() => validateAdministrationName("x".repeat(201)))),
    ).toBe("invalidInput");
  });

  it("accepts known departments only", () => {
    const snapshot = snapshotOf();

    expect(() => requireKnownDepartments(snapshot, ["d1", "d2"])).not.toThrow();
    expect(
      errorCode(thrown(() => requireKnownDepartments(snapshot, ["zz"]))),
    ).toBe("invalidInput");
  });

  it("rejects a name used by another record, ignoring case", () => {
    const records = [{ id: "d1", name: "One" }];

    expect(() =>
      requireUniqueAdministrationName(records, { id: "d1", name: " one " }),
    ).not.toThrow();
    expect(() =>
      requireUniqueAdministrationName(records, { id: "d9", name: "Nine" }),
    ).not.toThrow();
    expect(
      errorCode(
        thrown(() =>
          requireUniqueAdministrationName(records, { id: "d9", name: " ONE " }),
        ),
      ),
    ).toBe("invalidInput");
  });
});

describe("requireNoAgentScope", () => {
  function repository(
    agents: string[],
    connections: string[],
  ): AuthorizationRepository {
    return {
      agentProfiles: () => ({
        references: vi.fn(async () => agents.map((name) => ({ name }))),
      }),
      agentConnectionScopes: () => ({
        references: vi.fn(async () => connections.map((name) => ({ name }))),
      }),
    } as unknown as AuthorizationRepository;
  }
  const target = { kind: "group", targetId: "g1" } as const;

  it("passes when nothing references the target", async () => {
    await expect(
      requireNoAgentScope(repository([], []), account("a"), target),
    ).resolves.toBeUndefined();
  });

  it("names the references for an administrator", async () => {
    const error = await requireNoAgentScope(
      repository(["agent"], ["connection"]),
      administrator(),
      target,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AgentScopeInUseError);
    expect((error as AgentScopeInUseError).agents).toEqual([
      "agent",
      "connection",
    ]);
  });

  it("hides the names from other actors", async () => {
    const error = await requireNoAgentScope(
      repository(["agent"], []),
      account("a"),
      target,
    ).catch((caught: unknown) => caught);

    expect((error as AgentScopeInUseError).agents).toEqual([]);
  });
});
