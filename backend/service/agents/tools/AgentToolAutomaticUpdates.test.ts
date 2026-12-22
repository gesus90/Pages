import { expect, it, vi } from "vitest";

import { AgentAccessDeniedError } from "@/backend/error/AgentErrors";

import { AgentToolAutomaticUpdates } from "./AgentToolAutomaticUpdates";

import type { AgentToolAutomaticState } from "./AgentToolAutomaticState";
import type { AccountAccess } from "@/definition/Authorization";

const SAVED_AT = "2026-03-01T00:00:00.000Z";
const AFTER_SLOT = Date.parse("2026-03-01T12:00:00.000Z");

function account(overrides: Partial<AccountAccess> = {}): AccountAccess {
  return {
    userId: "admin",
    isAdmin: true,
    isActive: true,
    mode: "role",
    firstName: "Test",
    lastName: "Admin",
    allProjects: false,
    hasHadDepartment: false,
    role: null,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    ...overrides,
  };
}

function setup(current: AccountAccess | null): {
  readonly updates: AgentToolAutomaticUpdates;
  readonly checkUpdates: (actor: AccountAccess) => Promise<void>;
  readonly state: () => AgentToolAutomaticState;
} {
  let state: AgentToolAutomaticState = {
    version: 1,
    enabled: true,
    time: "03:00",
    configuredByUserId: "admin",
    configuredAt: SAVED_AT,
    lastScheduledSlot: null,
    waiting: [],
    lastRun: null,
  };
  const checkUpdates = vi.fn<(actor: AccountAccess) => Promise<void>>(
    async () => undefined,
  );
  const manager = {
    start: vi.fn(async () => undefined),
    whenInventoryReady: vi.fn(async () => undefined),
    checkUpdates,
    list: vi.fn(() => []),
    activities: vi.fn(() => []),
  };
  const updates = new AgentToolAutomaticUpdates({
    files: {
      readAutomaticUpdates: async () => state,
      writeAutomaticUpdates: async (next) => {
        state = next;
      },
      lock: async () => async () => undefined,
      isLocked: async () => false,
    },
    manager,
    jobs: {
      complete: async () => ({ outcome: "updated", diagnostic: null }),
      onManualStart: () => undefined,
    },
    resources: { reservations: async () => [] },
    account: async () => current,
    now: () => AFTER_SLOT,
    timeZone: "UTC",
  });
  return { updates, checkUpdates, state: () => state };
}

it("runs for an active administrator account outside the admin mode", async () => {
  const { updates, checkUpdates, state } = setup(account());

  await updates.runDue(new AbortController().signal);

  expect(checkUpdates).toHaveBeenCalledWith(
    expect.objectContaining({ userId: "admin", mode: "admin" }),
  );
  expect(state().lastRun?.skipped).toBeNull();
});

it.each([
  { name: "no administrator", current: account({ isAdmin: false }) },
  { name: "deactivated", current: account({ isActive: false }) },
  { name: "deleted", current: null },
])("skips the run when the account is $name", async ({ current }) => {
  const { updates, checkUpdates, state } = setup(current);

  await updates.runDue(new AbortController().signal);

  expect(checkUpdates).not.toHaveBeenCalled();
  expect(state().lastRun?.skipped).toBe("administrator_required");
});

it.each([
  { name: "a person who is no administrator", current: { isAdmin: false } },
  { name: "an administrator outside the admin mode", current: {} },
])("does not let $name change the setting", async ({ current }) => {
  const { updates } = setup(account(current));

  await expect(
    updates.configure(account(current), { enabled: false, time: "03:00" }),
  ).rejects.toBeInstanceOf(AgentAccessDeniedError);
});
