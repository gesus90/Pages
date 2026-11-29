import { expect, it, vi } from "vitest";

import { AgentAccessLevelChanges } from "./AgentAccessLevelChanges";

import type { AccountAccess } from "@/definition/Authorization";
import type { EmployeeStore } from "@/backend/database/repositories/employee/EmployeeStore";

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logEvent: mocks.logged }));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = doubleOf<AccountAccess>({
  userId: "u1",
  firstName: "Ada",
  lastName: " ",
});

interface Options {
  management?: boolean;
  administrator?: boolean;
  global?: boolean;
  host?: boolean | undefined;
  hasEnvironment?: boolean;
}

function build(options: Options = {}): {
  changes: AgentAccessLevelChanges;
  policy: Record<string, ReturnType<typeof vi.fn>>;
  activity: { recordAccessChange: ReturnType<typeof vi.fn> };
  models: { requireAllowed: ReturnType<typeof vi.fn> };
} {
  const policy = {
    isManagement: vi.fn(() => options.management ?? false),
    isAdministrator: vi.fn(() => options.administrator ?? true),
    hasGlobalAccess: vi.fn(() => options.global ?? true),
  };
  const activity = { recordAccessChange: vi.fn(async () => undefined) };
  const environment = {
    isNativeHostAvailable: vi.fn(async () => options.host),
  };
  const models = { requireAllowed: vi.fn(async () => undefined) };
  const changes = new AgentAccessLevelChanges(
    policy as never,
    activity as never,
    options.hasEnvironment === false ? undefined : (environment as never),
    models as never,
  );
  return { changes, policy, activity, models };
}

it("accepts an unchanged level without checks", async () => {
  const { changes, policy } = build();

  await changes.requireChange(actor, "yolo", "yolo");

  expect(policy.hasGlobalAccess).not.toHaveBeenCalled();
});

it("refuses the earlier workspace mode", async () => {
  await expect(
    build().changes.requireChange(actor, "read_only", "workspace"),
  ).rejects.toMatchObject({ code: "accessModeRequired" });
});

it("refuses YOLO for management without administrator rights", async () => {
  const { changes } = build({ management: true, administrator: false });

  await expect(
    changes.requireChange(actor, "read_only", "yolo"),
  ).rejects.toThrow();
});

it("refuses a change without global access", async () => {
  const { changes } = build({ global: false });

  await expect(
    changes.requireChange(actor, "yolo", "read_only"),
  ).rejects.toMatchObject({ code: "accessAdminRequired" });
});

it("refuses YOLO where the host is unavailable", async () => {
  const { changes } = build({ host: false });

  await expect(
    changes.requireChange(actor, "read_only", "yolo"),
  ).rejects.toMatchObject({ code: "accessUnsupported" });
});

it("allows YOLO on an available host, an unknown one or without environment", async () => {
  await build({ host: true }).changes.requireChange(actor, "read_only", "yolo");
  await build({ host: undefined }).changes.requireChange(
    actor,
    "read_only",
    "yolo",
  );
  await build({ hasEnvironment: false }).changes.requireChange(
    actor,
    "read_only",
    "yolo",
  );
  await build({ management: true, administrator: true }).changes.requireChange(
    actor,
    "read_only",
    "yolo",
  );
});

it("lets an administrator switch tool groups on and others narrow only", () => {
  const { changes } = build({ global: false });

  changes.requireToolGroupChange(actor, ["web"], ["web", "files"]);
  expect(() => changes.requireToolGroupChange(actor, ["web"], [])).toThrow();
  expect(() =>
    build().changes.requireToolGroupChange(actor, ["web"], []),
  ).not.toThrow();
});

it("records a change in the activity and the log", async () => {
  const { changes, activity } = build();

  await changes.record(doubleOf<EmployeeStore>({}), {
    agentId: "a",
    actor,
    from: null,
    to: "read_only",
  });

  expect(activity.recordAccessChange).toHaveBeenCalledWith(expect.anything(), {
    agentId: "a",
    from: null,
    to: "read_only",
    actorId: "u1",
    actorName: "Ada",
  });
  expect(mocks.logged).toHaveBeenCalledOnce();
});

function storeWith(current: unknown): {
  store: EmployeeStore;
  employees: { setAccessLevel: ReturnType<typeof vi.fn> };
} {
  const employees = {
    find: vi.fn(async () => current),
    setAccessLevel: vi.fn(async () => undefined),
  };
  return {
    store: doubleOf<EmployeeStore>({ employees: () => employees }),
    employees,
  };
}

it("refuses updates of oneself or by non-administrators", async () => {
  const { store } = storeWith(null);
  const change = {
    agentId: "u1",
    access: "yolo",
    expectedAccess: "read_only",
  } as const;

  await expect(build().changes.update(store, actor, change)).rejects.toThrow();
  await expect(
    build({ administrator: false }).changes.update(store, actor, {
      ...change,
      agentId: "a",
    }),
  ).rejects.toThrow();
});

it("refuses updates of a missing agent and on conflict", async () => {
  const change = {
    agentId: "a",
    access: "yolo",
    expectedAccess: "read_only",
  } as const;

  await expect(
    build().changes.update(storeWith(null).store, actor, change),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    build().changes.update(storeWith({ access: "yolo" }).store, actor, change),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

it("reports an unchanged level as false", async () => {
  const { store } = storeWith({ access: "read_only" });

  expect(
    await build().changes.update(store, actor, {
      agentId: "a",
      access: "read_only",
      expectedAccess: "read_only",
    }),
  ).toBe(false);
});

it("applies and records a change", async () => {
  const { store, employees } = storeWith({ access: "read_only" });
  const { changes, models, activity } = build();

  const result = await changes.update(store, actor, {
    agentId: "a",
    access: "yolo",
    expectedAccess: "read_only",
  });

  expect(result).toBe(true);
  expect(models.requireAllowed).toHaveBeenCalled();
  expect(employees.setAccessLevel).toHaveBeenCalledWith("a", "yolo");
  expect(activity.recordAccessChange).toHaveBeenCalled();
});
