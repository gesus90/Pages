import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { GroupAdministrationService } from "./GroupAdministrationService";
import {
  account,
  administrator,
  errorCode,
  MANAGEMENT_ROLE,
  rejection,
  USER_MANAGER_ROLE,
} from "./AdministrationTestFixture";
import { AgentOperationError } from "@/backend/error/AgentOperationError";

import type { ServerCache } from "@/backend/cache/ServerCache";
import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import type { AccountAccess } from "@/definition/Authorization";
import type { UserGroup } from "@/definition/UserGroup";

interface Setup {
  readonly service: GroupAdministrationService;
  readonly save: Mock;
  readonly remove: Mock;
  readonly cache: { readonly invalidateWorkItems: Mock };
}

function setup(
  accounts: readonly AccountAccess[],
  groups: readonly UserGroup[] = [],
  references: string[] = [],
): Setup {
  const save = vi.fn();
  const remove = vi.fn();
  const repository = {
    snapshot: vi.fn(async () => ({ accounts, roles: [], departments: [] })),
    transaction: vi.fn(
      async (work: (scope: unknown) => Promise<unknown>): Promise<unknown> =>
        work(repository),
    ),
    groups: () => ({
      findAll: vi.fn(async () => groups),
      save,
      delete: remove,
    }),
    agentProfiles: () => ({
      references: vi.fn(async () => references.map((name) => ({ name }))),
    }),
    agentConnectionScopes: () => ({ references: vi.fn(async () => []) }),
  };
  const cache = { invalidateWorkItems: vi.fn() };
  const service = new GroupAdministrationService(
    repository as unknown as AuthorizationRepository,
    cache as unknown as ServerCache,
  );
  return { service, save, remove, cache };
}

const admin = administrator();
const userManager = account("um", {
  role: USER_MANAGER_ROLE,
  departments: ["d1"],
});
const boss = account("boss", { role: MANAGEMENT_ROLE });
const inScope = account("in", { departments: ["d1"] });
const outOfScope = account("out", { departments: ["d2"] });
const free = account("free");
const gone = account("gone", { isActive: false });

describe("pageData", () => {
  it("returns nothing to an actor who manages no users", async () => {
    const { service } = setup([account("plain")]);

    expect(await service.pageData("plain")).toEqual({
      canManage: false,
      canSetLeaders: false,
      groups: [],
    });
  });

  it("lists every group with full detail for an administrator", async () => {
    const { service } = setup(
      [admin, inScope, outOfScope],
      [
        { id: "g1", name: "A", memberIds: ["in", "out"], leaderIds: ["in"] },
        { id: "g2", name: "B", memberIds: [] },
      ],
    );

    const page = await service.pageData("admin");

    expect(page.canSetLeaders).toBe(true);
    expect(page.groups).toEqual([
      {
        canEdit: true,
        canReadAgents: true,
        id: "g1",
        leaderIds: ["in"],
        memberCount: 2,
        memberIds: ["in", "out"],
        name: "A",
      },
      {
        canEdit: true,
        canReadAgents: true,
        id: "g2",
        leaderIds: [],
        memberCount: 0,
        memberIds: [],
        name: "B",
      },
    ]);
  });

  it("limits a user manager to groups and members in scope", async () => {
    const { service } = setup(
      [userManager, inScope, outOfScope],
      [
        {
          id: "g1",
          name: "Mixed",
          memberIds: ["in", "out"],
          leaderIds: ["in", "out"],
        },
        { id: "g2", name: "Hidden", memberIds: ["out"] },
        { id: "g3", name: "Empty", memberIds: [] },
        { id: "g4", name: "Led", memberIds: ["um"], leaderIds: ["um"] },
      ],
    );

    const page = await service.pageData("um");

    expect(page.canSetLeaders).toBe(false);
    expect(page.groups.map((group) => group.id)).toEqual(["g1", "g3", "g4"]);
    expect(page.groups[0]).toMatchObject({
      canEdit: false,
      canReadAgents: false,
      leaderIds: ["in"],
      memberCount: 2,
      memberIds: ["in"],
    });
    expect(page.groups[2]?.canReadAgents).toBe(true);
  });
});

describe("saveGroup", () => {
  it("creates a group and invalidates the work item cache", async () => {
    const { service, save, cache } = setup([admin, inScope]);

    await service.saveGroup("admin", {
      id: "g1",
      name: " Team ",
      memberIds: ["in"],
    });

    expect(save).toHaveBeenCalledWith({
      id: "g1",
      name: "Team",
      memberIds: ["in"],
    });
    expect(cache.invalidateWorkItems).toHaveBeenCalledOnce();
  });

  it("rejects invalid groups", async () => {
    const { service } = setup(
      [admin, inScope, gone],
      [{ id: "other", name: "Taken", memberIds: ["in"] }],
    );
    const base = { id: "g1", name: "Team", memberIds: ["in"] };
    const invalid = [
      { ...base, name: "  " },
      { ...base, name: "x".repeat(201) },
      { ...base, memberIds: [] },
      { ...base, memberIds: ["nobody"] },
      { ...base, memberIds: ["gone"] },
      { ...base, leaderIds: ["admin"] },
      { ...base, name: "taken" },
    ];

    for (const input of invalid) {
      expect(
        errorCode(await rejection(service.saveGroup("admin", input))),
      ).toBe("invalidInput");
    }
  });

  it("allows an empty group on request and for management", async () => {
    const empty = { id: "g1", name: "Empty", memberIds: [] };
    const byAdmin = setup([admin]);
    const byBoss = setup([boss]);

    await byAdmin.service.saveGroup("admin", empty, { allowEmpty: true });
    await byBoss.service.saveGroup("boss", empty);

    expect(byAdmin.save).toHaveBeenCalledOnce();
    expect(byBoss.save).toHaveBeenCalledOnce();
  });

  it("rejects members outside the actor's scope", async () => {
    const { service } = setup([userManager, outOfScope]);

    expect(
      errorCode(
        await rejection(
          service.saveGroup("um", { id: "g1", name: "T", memberIds: ["out"] }),
        ),
      ),
    ).toBe("forbidden");
  });
});

describe("saveGroup leaders and management", () => {
  it("lets only administrators change the leaders", async () => {
    const stored: UserGroup = {
      id: "g1",
      name: "T",
      memberIds: ["in", "free"],
      leaderIds: ["in"],
    };
    const accounts = [admin, userManager, inScope, free];
    const byManager = setup(accounts, [stored]);
    const byAdmin = setup(accounts, [stored]);

    expect(
      errorCode(
        await rejection(
          byManager.service.saveGroup("um", { ...stored, leaderIds: [] }),
        ),
      ),
    ).toBe("forbidden");
    await byAdmin.service.saveGroup("admin", {
      ...stored,
      leaderIds: ["free"],
    });
    expect(byAdmin.save).toHaveBeenCalledOnce();
  });

  it("treats unchanged or unset leaders as no leader change", async () => {
    const stored: UserGroup = {
      id: "g1",
      name: "T",
      memberIds: ["in"],
      leaderIds: ["in"],
    };
    const noLeaders: UserGroup = { id: "g2", name: "U", memberIds: ["in"] };
    const { service, save } = setup(
      [userManager, inScope],
      [stored, noLeaders],
    );

    await service.saveGroup("um", { ...stored, leaderIds: ["in", "in"] });
    await service.saveGroup("um", { ...stored, name: "Renamed" });
    await service.saveGroup("um", { ...noLeaders, leaderIds: [] });

    expect(save).toHaveBeenCalledTimes(3);
  });

  it("stops management from touching administrators or itself", async () => {
    const adminTarget = administrator("root");
    const { service } = setup([boss, adminTarget, free]);

    const withAdmin = await rejection(
      service.saveGroup("boss", { id: "g1", name: "T", memberIds: ["root"] }),
    );
    const withSelf = await rejection(
      service.saveGroup("boss", { id: "g1", name: "T", memberIds: ["boss"] }),
    );
    const leaderOnly = await rejection(
      service.saveGroup("boss", {
        id: "g1",
        name: "T",
        memberIds: ["free", "boss"],
        leaderIds: ["boss"],
      }),
    );
    await service.saveGroup("boss", {
      id: "g1",
      name: "T",
      memberIds: ["free"],
    });

    for (const error of [withAdmin, withSelf, leaderOnly]) {
      expect(error).toBeInstanceOf(AgentOperationError);
    }
  });
});

describe("deleteGroup", () => {
  const group: UserGroup = { id: "g1", name: "T", memberIds: ["in"] };

  it("deletes a group and invalidates the cache", async () => {
    const { service, remove, cache } = setup([admin, inScope], [group]);

    await service.deleteGroup("admin", "g1");

    expect(remove).toHaveBeenCalledWith("g1");
    expect(cache.invalidateWorkItems).toHaveBeenCalledOnce();
  });

  it("rejects unknown, out-of-scope and in-use groups", async () => {
    const outside: UserGroup = { id: "g2", name: "O", memberIds: ["out"] };
    const unknown = setup([admin]);
    const scoped = setup([userManager, outOfScope], [outside]);
    const used = setup([admin, inScope], [group], ["agent"]);

    expect(
      errorCode(await rejection(unknown.service.deleteGroup("admin", "x"))),
    ).toBe("notFound");
    expect(
      errorCode(await rejection(scoped.service.deleteGroup("um", "g2"))),
    ).toBe("forbidden");
    expect(
      errorCode(await rejection(used.service.deleteGroup("admin", "g1"))),
    ).toBe("agentInUse");
    expect(used.remove).not.toHaveBeenCalled();
  });

  it("stops management from removing a group with an administrator", async () => {
    const { service } = setup(
      [boss, administrator("root")],
      [{ id: "g1", name: "T", memberIds: ["root"] }],
    );

    expect(await rejection(service.deleteGroup("boss", "g1"))).toBeInstanceOf(
      AgentOperationError,
    );
  });
});
