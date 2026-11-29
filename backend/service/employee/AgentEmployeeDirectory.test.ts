import { expect, it, vi } from "vitest";

import { AgentEmployeeDirectory } from "./AgentEmployeeDirectory";

import type { AuthorizationSnapshot } from "@/backend/database/repositories/AuthorizationRepository";
import type { AccountAccess } from "@/definition/Authorization";

type Dependencies = ConstructorParameters<typeof AgentEmployeeDirectory>[0];

function user(id: string, change: Record<string, unknown> = {}): unknown {
  return {
    id,
    username: `${id}-name`,
    displayName: `Name ${id}`,
    isAgent: true,
    isActive: true,
    avatarColor: "#ef4444",
    avatarType: "image",
    avatarImageUrl: "/avatar.png",
    ...change,
  };
}

function employee(id: string, change: Record<string, unknown> = {}): unknown {
  return {
    userId: id,
    access: "standard",
    hasAdministratorRights: false,
    isLearningEnabled: true,
    lastLearningAt: "2026-03-10 12:00:00",
    createdAt: "2026-01-01 00:00:00",
    updatedAt: "not a database time",
    lastLearningResult: null,
    dreamRequest: null,
    dreamSchedule: {
      isEnabled: false,
      interval: 1,
      unit: "days",
      time: null,
      weekday: null,
      isOnFullLogbook: true,
    },
    connectionId: "c1",
    claudeMonthlyCostLimitUsd: undefined,
    model: "m",
    reasoningEffort: "low",
    disabledToolGroups: [],
    soul: "soul",
    instructions: "instructions",
    voiceId: "v",
    voiceSpeedTenths: 10,
    memory: "one two three",
    dream: "dream",
    memoryCharacters: 100,
    dreamCharacters: 50,
    revision: 4,
    ...change,
  };
}

function account(id: string, change: Record<string, unknown> = {}): unknown {
  return {
    userId: id,
    role: { id: "r1", name: "Role" },
    departments: ["d1", "gone"],
    ...change,
  };
}

function setup(
  users: readonly unknown[],
  employees: readonly unknown[],
): {
  readonly directory: AgentEmployeeDirectory;
  readonly describe: ReturnType<typeof vi.fn>;
} {
  const describe = vi.fn(() =>
    Promise.resolve({ modelName: "Model", provider: "claude" }),
  );
  const store = {
    employees: () => ({
      list: () => Promise.resolve(employees),
      find: (id: string) =>
        Promise.resolve(
          employees.find(
            (entry) => (entry as { userId: string }).userId === id,
          ),
        ),
    }),
    identities: () => ({
      jobTitles: () => Promise.resolve(new Map([["a1", "Lead"]])),
    }),
    memory: () => ({ archiveWords: () => Promise.resolve(7) }),
    sessionSettings: () => ({
      read: () => Promise.resolve({ dreamTime: "03:00" }),
    }),
  };
  const authorization = {
    employees: () => store,
    users: () => ({
      findAll: () => Promise.resolve(users),
      findById: (id: string) =>
        Promise.resolve(
          users.find((entry) => (entry as { id: string }).id === id),
        ),
    }),
  };
  const dependencies = {
    authorization,
    models: { describe },
    activity: { cost: () => Promise.resolve({ usd: 1 }) },
  } as unknown as Dependencies;
  return { directory: new AgentEmployeeDirectory(dependencies), describe };
}

const snapshot = {
  accounts: [account("a1"), account("a2", { role: null })],
  departments: [{ id: "d1" }],
} as unknown as AuthorizationSnapshot;

it("lists visible agents with their accounts", async () => {
  const { directory } = setup(
    [
      user("a1"),
      user("a2", { avatarType: "color", avatarColor: undefined }),
      user("human", { isAgent: false }),
      user("a3"),
      user("a4"),
      user("a5"),
    ],
    [employee("a1"), employee("a2"), employee("a4"), employee("a5")],
  );

  const items = await directory.list(
    snapshot,
    (access: AccountAccess) => access.userId !== "a5",
  );

  expect(items.map((item) => item.id)).toEqual(["a1", "a2"]);
  expect(items[0]).toMatchObject({
    position: "Lead",
    avatarColor: "#ef4444",
    avatarImageUrl: "/avatar.png",
    roleId: "r1",
    roleName: "Role",
    modelName: "Model",
  });
  expect(items[1]).toMatchObject({
    position: null,
    avatarColor: null,
    avatarImageUrl: null,
    roleId: null,
    roleName: null,
  });
});

it("gives no image URL to an image avatar without one", async () => {
  const { directory } = setup(
    [user("a1", { avatarImageUrl: undefined })],
    [employee("a1")],
  );

  const items = await directory.list(snapshot, () => true);

  expect(items[0]?.avatarImageUrl).toBeNull();
});

it("reads the full panel of one agent", async () => {
  const { directory } = setup([user("a1")], [employee("a1")]);

  const detail = await directory.detail(snapshot, snapshot.accounts[0]);

  expect(detail).toMatchObject({
    id: "a1",
    departmentIds: ["d1"],
    settings: { connectionId: "c1", claudeMonthlyCostLimitUsd: null },
    memoryUsage: { coreWords: 3, archiveWords: 7 },
    learning: {
      isEnabled: true,
      dreamTime: "03:00",
      lastRunAt: "2026-03-10T12:00:00Z",
      nextRunAt: null,
    },
    cost: { usd: 1 },
    revision: 4,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "not a database time",
  });
});

it("reports the next dream run and the cost limit when set", async () => {
  const { directory } = setup(
    [user("a1")],
    [
      employee("a1", {
        claudeMonthlyCostLimitUsd: 5,
        dreamSchedule: {
          ...(employee("a1") as { dreamSchedule: object }).dreamSchedule,
          isEnabled: true,
        },
      }),
    ],
  );

  const detail = await directory.detail(snapshot, snapshot.accounts[0]);

  expect(detail.settings.claudeMonthlyCostLimitUsd).toBe(5);
  expect(detail.learning.nextRunAt).not.toBeNull();
});

it("refuses a panel for an unknown agent", async () => {
  const { directory } = setup([user("a1")], []);
  const { directory: withoutUser } = setup([], [employee("a1")]);

  await expect(
    directory.detail(snapshot, snapshot.accounts[0]),
  ).rejects.toMatchObject({ code: "notFound" });
  await expect(
    withoutUser.detail(snapshot, snapshot.accounts[0]),
  ).rejects.toMatchObject({ code: "notFound" });
});

it("keeps a stored time that cannot be converted and a missing position", async () => {
  const { directory } = setup(
    [user("a2")],
    [employee("a2", { createdAt: null, updatedAt: null })],
  );

  const detail = await directory.detail(snapshot, snapshot.accounts[1]);

  expect(detail.position).toBeNull();
  expect(detail.createdAt).toBeNull();
  expect(detail.updatedAt).toBeNull();
});
