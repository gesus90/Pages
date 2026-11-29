import { expect, it, vi } from "vitest";

import { AgentDeletionService } from "./AgentDeletionService";

import type { AgentDeletionDependencies } from "./AgentDeletionService";

const mocks = vi.hoisted(() => ({
  channels: [] as string[],
  isAdministrator: vi.fn(),
  isManagement: vi.fn(),
  has: vi.fn(),
  canChange: vi.fn(),
}));

vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    public isAdministrator = mocks.isAdministrator;
    public isManagement = mocks.isManagement;
    public has = mocks.has;
    public canChange = mocks.canChange;

    public constructor(channel: string) {
      mocks.channels.push(channel);
    }
  },
}));

const NOW = new Date("2026-03-01T12:00:00.000Z");

interface Account {
  userId: string;
  isActive: boolean;
  isAdmin?: boolean;
  isAgent?: boolean;
  role?: { name: string };
}

const actor: Account = { userId: "actor", isActive: true };
const agent: Account = { userId: "agent", isActive: true, isAgent: true };

type Mock = ReturnType<typeof vi.fn>;

interface Setup {
  readonly service: AgentDeletionService;
  readonly dependencies: AgentDeletionDependencies;
  readonly authorization: {
    snapshot: Mock;
    users: () => { findById: Mock };
    employees: () => unknown;
    transaction: Mock;
  };
  readonly deletions: Record<
    | "findDeletion"
    | "findOperation"
    | "findPreview"
    | "inventory"
    | "savePreview"
    | "saveOperation"
    | "delete"
    | "restore"
    | "listDeleted",
    Mock
  >;
  readonly purges: Record<
    "expired" | "purge" | "pendingFiles" | "acknowledgeFile",
    Mock
  >;
  readonly cache: Record<
    "invalidateUsers" | "invalidateProjectMembership" | "invalidateWorkItems",
    Mock
  >;
  readonly files: { readonly remove: Mock };
}

function setup(accounts: Account[] = [actor, agent]): Setup {
  const deletions = {
    findDeletion: vi.fn().mockResolvedValue(null),
    findOperation: vi.fn().mockResolvedValue(null),
    findPreview: vi.fn(),
    inventory: vi.fn().mockResolvedValue({
      fingerprint: "fp",
      blockers: [],
      deletes: { a: 1 },
      keeps: { b: 2 },
      ownedPlans: [],
    }),
    savePreview: vi.fn(),
    saveOperation: vi.fn(),
    delete: vi.fn(),
    restore: vi.fn(),
    listDeleted: vi.fn().mockResolvedValue({ agents: [], nextCursor: null }),
  };
  const purges = {
    expired: vi.fn().mockResolvedValue([]),
    purge: vi.fn(),
    pendingFiles: vi.fn().mockResolvedValue({ entries: [] }),
    acknowledgeFile: vi.fn(),
  };
  const authorization = {
    snapshot: vi.fn().mockResolvedValue({ accounts }),
    users: () => ({
      findById: vi.fn().mockResolvedValue({ displayName: "Pica" }),
    }),
    employees: () => ({
      deletions: () => deletions,
      deletionPurges: () => purges,
    }),
    transaction: vi.fn(
      async (work: (value: unknown) => Promise<unknown>): Promise<unknown> =>
        work(authorization),
    ),
  };
  const cache = {
    invalidateUsers: vi.fn(),
    invalidateProjectMembership: vi.fn(),
    invalidateWorkItems: vi.fn(),
  };
  const files = { remove: vi.fn() };
  const dependencies = {
    authorization,
    cache,
    now: () => NOW,
    files,
  } as unknown as AgentDeletionDependencies;
  return {
    service: new AgentDeletionService(dependencies),
    dependencies,
    authorization,
    deletions,
    purges,
    cache,
    files,
  };
}

function allow(): void {
  mocks.isAdministrator.mockReturnValue(true);
  mocks.isManagement.mockReturnValue(false);
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error: unknown) {
    const failure = error as { code: string; reason: string };
    return `${failure.code}:${failure.reason}`;
  }
  return "none";
}

it("creates the failure with its code and reason", async () => {
  const { service } = setup();

  const text = await service
    .delete("a", "b", "", "op")
    .catch((e: unknown) => e);

  expect(text).toMatchObject({
    name: "AgentDeletionError",
    code: "INVALID_REQUEST",
    reason: "preview_missing",
  });
});

it("builds a service for another channel", () => {
  const { service } = setup();
  mocks.channels.length = 0;

  expect(service.forChannel("mcp")).toBeInstanceOf(AgentDeletionService);
  expect(mocks.channels).toEqual(["mcp"]);
});

it("saves a preview of an administrator", async () => {
  allow();
  const { service, deletions } = setup();

  const preview = await service.preview("actor", "agent");

  expect(preview).toMatchObject({
    agentId: "agent",
    displayName: "Pica",
    expiresAt: "2026-03-01T12:10:00.000Z",
  });
  expect(deletions.savePreview).toHaveBeenCalledWith(
    expect.objectContaining({ fingerprint: "fp", actorId: "actor" }),
  );
});

it("uses the real clock and the default channel", async () => {
  allow();
  const { dependencies } = setup();
  const service = new AgentDeletionService({
    ...dependencies,
    now: undefined,
  });

  const preview = await service.preview("actor", "agent");

  expect(new Date(preview.expiresAt).getTime()).toBeGreaterThan(Date.now());
});

it("refuses a preview of a deleted agent", async () => {
  allow();
  const { service, deletions } = setup();
  deletions.findDeletion.mockResolvedValueOnce({ restorableUntil: "x" });

  expect(await reason(service.preview("actor", "agent"))).toBe(
    "NOT_FOUND:not_found",
  );
});

it("refuses a preview of a missing user", async () => {
  allow();
  const { service, authorization } = setup();
  authorization.users = () => ({
    findById: vi.fn().mockResolvedValue(null),
  });

  expect(await reason(service.preview("actor", "agent"))).toBe(
    "NOT_FOUND:not_found",
  );
});

it("checks the target rules in order", async () => {
  allow();
  const admin = { ...agent, isAdmin: true };
  const human = { userId: "human", isActive: true };
  const inactive = { ...actor, isActive: false };
  const cases: [Account[], string, string, string][] = [
    [[agent], "actor", "agent", "FORBIDDEN:not_authorized"],
    [[inactive, agent], "actor", "agent", "FORBIDDEN:not_authorized"],
    [[actor], "actor", "agent", "NOT_FOUND:not_found"],
    [[agent], "agent", "agent", "FORBIDDEN:self"],
    [[actor, admin], "actor", "agent", "FORBIDDEN:admin_target"],
    [[actor, human], "actor", "human", "FORBIDDEN:human_target"],
  ];
  for (const [accounts, actorId, agentId, expected] of cases) {
    const { service } = setup(accounts);

    expect(await reason(service.preview(actorId, agentId))).toBe(expected);
  }
});

it("refuses management that is no administrator", async () => {
  mocks.isAdministrator.mockReturnValue(false);
  mocks.isManagement.mockReturnValue(true);
  const { service } = setup();

  expect(await reason(service.preview("actor", "agent"))).toBe(
    "FORBIDDEN:core_system",
  );
});

it("allows a manager of users and refuses other roles", async () => {
  mocks.isAdministrator.mockReturnValue(false);
  mocks.isManagement.mockReturnValue(false);
  mocks.has.mockReturnValue(true);
  mocks.canChange.mockReturnValue(true);
  const manager = { ...actor, role: { name: "Verwaltung" } };
  const allowed = setup([manager, agent]);

  expect(await reason(allowed.service.preview("actor", "agent"))).toBe("none");

  mocks.canChange.mockReturnValue(false);
  expect(await reason(allowed.service.preview("actor", "agent"))).toBe(
    "FORBIDDEN:not_authorized",
  );
  const other = setup([{ ...actor, role: { name: "Other" } }, agent]);
  expect(await reason(other.service.preview("actor", "agent"))).toBe(
    "FORBIDDEN:not_authorized",
  );
  const roleless = setup([actor, agent]);
  expect(await reason(roleless.service.preview("actor", "agent"))).toBe(
    "FORBIDDEN:not_authorized",
  );
});

const preview = {
  agentId: "agent",
  actorId: "actor",
  fingerprint: "fp",
  expiresAt: "2026-03-01T12:05:00.000Z",
};

it("requires a preview and an operation to delete", async () => {
  const { service } = setup();

  expect(await reason(service.delete("actor", "agent", "p", ""))).toBe(
    "INVALID_REQUEST:operation_missing",
  );
});

it("deletes an agent after a current preview", async () => {
  allow();
  const { service, deletions, cache } = setup();
  deletions.findPreview.mockResolvedValue(preview);

  const result = await service.delete("actor", "agent", "p", "op");

  expect(result).toEqual({
    agentId: "agent",
    deletedAt: NOW.toISOString(),
    restorableUntil: "2026-03-08T12:00:00.000Z",
  });
  expect(deletions.delete).toHaveBeenCalledWith(
    expect.objectContaining({ eventId: "op", displayName: "Pica" }),
  );
  expect(cache.invalidateWorkItems).toHaveBeenCalled();
});

it("replays a recorded delete operation", async () => {
  const { service, deletions } = setup();
  const recorded = {
    agentId: "agent",
    deletedAt: "d",
    restorableUntil: "r",
  };
  deletions.findOperation.mockResolvedValue({
    action: "delete",
    actorId: "actor",
    agentId: "agent",
    result: JSON.stringify(recorded),
  });

  expect(await service.delete("actor", "agent", "p", "op")).toEqual(recorded);
  for (const operation of [
    { action: "restore", actorId: "actor", agentId: "agent" },
    { action: "delete", actorId: "x", agentId: "agent" },
    { action: "delete", actorId: "actor", agentId: "x" },
  ]) {
    deletions.findOperation.mockResolvedValue({ ...operation, result: "{}" });
    expect(await reason(service.delete("actor", "agent", "p", "op"))).toBe(
      "CONFLICT:preview_stale",
    );
  }
});

it("refuses to delete in every stale situation", async () => {
  allow();
  const { service, deletions, authorization } = setup();
  deletions.findDeletion.mockResolvedValueOnce({});
  expect(await reason(service.delete("actor", "agent", "p", "op"))).toBe(
    "NOT_FOUND:not_found",
  );

  for (const found of [
    undefined,
    { ...preview, agentId: "x" },
    { ...preview, actorId: "x" },
  ]) {
    deletions.findPreview.mockResolvedValueOnce(found);
    expect(await reason(service.delete("actor", "agent", "p", "op"))).toBe(
      "CONFLICT:preview_stale",
    );
  }

  deletions.findPreview.mockResolvedValueOnce({
    ...preview,
    expiresAt: NOW.toISOString(),
  });
  expect(await reason(service.delete("actor", "agent", "p", "op"))).toBe(
    "CONFLICT:preview_expired",
  );

  deletions.findPreview.mockResolvedValue(preview);
  deletions.inventory.mockResolvedValueOnce({
    blockers: ["run"],
    fingerprint: "fp",
  });
  expect(await reason(service.delete("actor", "agent", "p", "op"))).toBe(
    "CONFLICT:active_runs",
  );
  deletions.inventory.mockResolvedValueOnce({
    blockers: [],
    fingerprint: "other",
  });
  expect(await reason(service.delete("actor", "agent", "p", "op"))).toBe(
    "CONFLICT:preview_stale",
  );
  authorization.users = () => ({ findById: vi.fn().mockResolvedValue(null) });
  expect(await reason(service.delete("actor", "agent", "p", "op"))).toBe(
    "NOT_FOUND:not_found",
  );
});

it("restores an agent inside the window", async () => {
  allow();
  const { service, deletions, cache } = setup();
  deletions.findDeletion.mockResolvedValue({
    restorableUntil: "2026-03-02T00:00:00.000Z",
  });

  const result = await service.restore("actor", "agent", "op");

  expect(result).toEqual({ agentId: "agent", restoredAt: NOW.toISOString() });
  expect(deletions.restore).toHaveBeenCalledWith(
    "agent",
    "actor",
    NOW.toISOString(),
    "op",
  );
  expect(cache.invalidateUsers).toHaveBeenCalled();
});

it("refuses a restore without operation, unknown, expired or by non-administrators", async () => {
  allow();
  const { service, deletions } = setup();
  expect(await reason(service.restore("actor", "agent", ""))).toBe(
    "INVALID_REQUEST:operation_missing",
  );
  expect(await reason(service.restore("actor", "agent", "op"))).toBe(
    "NOT_FOUND:not_found",
  );
  deletions.findDeletion.mockResolvedValue({
    restorableUntil: NOW.toISOString(),
  });
  expect(await reason(service.restore("actor", "agent", "op"))).toBe(
    "NOT_FOUND:not_found",
  );
  mocks.isAdministrator.mockReturnValue(false);
  expect(await reason(service.restore("actor", "agent", "op"))).toBe(
    "FORBIDDEN:not_authorized",
  );
  expect(await reason(service.restore("ghost", "agent", "op"))).toBe(
    "FORBIDDEN:not_authorized",
  );
});

it("replays a recorded restore operation", async () => {
  const { service, deletions } = setup();
  const recorded = { agentId: "agent", restoredAt: "t" };
  deletions.findOperation.mockResolvedValue({
    action: "restore",
    actorId: "actor",
    agentId: "agent",
    result: JSON.stringify(recorded),
  });
  expect(await service.restore("actor", "agent", "op")).toEqual(recorded);
  for (const operation of [
    { action: "delete", actorId: "actor", agentId: "agent" },
    { action: "restore", actorId: "x", agentId: "agent" },
    { action: "restore", actorId: "actor", agentId: "x" },
  ]) {
    deletions.findOperation.mockResolvedValue({ ...operation, result: "{}" });
    expect(await reason(service.restore("actor", "agent", "op"))).toBe(
      "CONFLICT:preview_stale",
    );
  }
});

it("lists deleted agents for administrators", async () => {
  allow();
  const { service, deletions } = setup();

  expect(await service.deleted("actor", "c", 5)).toEqual({
    agents: [],
    nextCursor: null,
  });
  expect(deletions.listDeleted).toHaveBeenCalledWith("c", 5, NOW.toISOString());
  mocks.isAdministrator.mockReturnValue(false);
  expect(await reason(service.deleted("actor", null, 5))).toBe(
    "FORBIDDEN:not_authorized",
  );
});

it("purges expired agents and cleans pending files", async () => {
  allow();
  const { service, purges, deletions, files, cache } = setup();
  purges.expired.mockResolvedValue(["a", "b", "c"]);
  deletions.findDeletion
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ restorableUntil: "2099-01-01T00:00:00.000Z" })
    .mockResolvedValueOnce({ restorableUntil: "2020-01-01T00:00:00.000Z" });
  purges.pendingFiles.mockResolvedValue({
    entries: [{ kind: "chat", name: "f" }],
  });

  await service.purgeExpired();

  expect(purges.purge).toHaveBeenCalledTimes(1);
  expect(purges.purge.mock.calls[0]?.[0]).toBe("c");
  expect(cache.invalidateUsers).toHaveBeenCalledTimes(3);
  expect(files.remove).toHaveBeenCalledWith("chat", "f");
  expect(purges.acknowledgeFile).toHaveBeenCalledWith("chat", "f");
});

it("skips the file cleanup without a file store", async () => {
  const { dependencies, purges } = setup();
  const service = new AgentDeletionService({
    ...dependencies,
    files: undefined,
  });

  await service.purgeExpired();

  expect(purges.pendingFiles).not.toHaveBeenCalled();
});
