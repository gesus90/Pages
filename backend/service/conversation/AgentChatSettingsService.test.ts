import { expect, it, vi } from "vitest";

import { AgentChatSettingsService } from "./AgentChatSettingsService";

import type { AccountAccess } from "@/definition/Authorization";

const state = vi.hoisted(() => ({ isAdministrator: true }));

vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    /** Answers as the test sets it. */
    public isAdministrator(): boolean {
      return state.isAdministrator;
    }
  },
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = doubleOf<AccountAccess>({ id: "u1" });
const stored = { hourlyMessageLimit: 30, scheduledTaskLimit: 5, revision: 2 };

function serviceOf(): {
  service: AgentChatSettingsService;
  read: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
} {
  const read = vi.fn(async () => stored);
  const save = vi.fn(async () => undefined);
  return {
    service: new AgentChatSettingsService(doubleOf({ read, save })),
    read,
    save,
  };
}

it("reads the current settings and the administration card", async () => {
  state.isAdministrator = true;
  const { service } = serviceOf();

  expect(await service.current()).toBe(stored);
  expect(await service.administration(actor)).toBe(stored);
});

it("denies a person who is no administrator", async () => {
  state.isAdministrator = false;
  const { service, save } = serviceOf();

  await expect(service.administration(actor)).rejects.toThrow();
  await expect(
    service.save(actor, { hourlyMessageLimit: 10, revision: 1 }),
  ).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
});

it("saves both limits as submitted", async () => {
  state.isAdministrator = true;
  const { service, save, read } = serviceOf();

  await service.save(actor, {
    hourlyMessageLimit: 10,
    scheduledTaskLimit: 3,
    revision: 4,
  });

  expect(save).toHaveBeenCalledWith({
    hourlyMessageLimit: 10,
    scheduledTaskLimit: 3,
    revision: 4,
  });
  expect(read).not.toHaveBeenCalled();
});

it("keeps the stored task limit when none is submitted", async () => {
  state.isAdministrator = true;
  const { service, save } = serviceOf();

  await service.save(actor, { hourlyMessageLimit: 10, revision: 4 });

  expect(save).toHaveBeenCalledWith({
    hourlyMessageLimit: 10,
    scheduledTaskLimit: 5,
    revision: 4,
  });
});

it("rejects limits outside their range", async () => {
  state.isAdministrator = true;
  const { service, save } = serviceOf();

  await expect(
    service.save(actor, { hourlyMessageLimit: 1.5, revision: 1 }),
  ).rejects.toMatchObject({ code: "profile_invalid" });
  await expect(
    service.save(actor, { hourlyMessageLimit: 10_000_000, revision: 1 }),
  ).rejects.toMatchObject({ code: "profile_invalid" });
  await expect(
    service.save(actor, {
      hourlyMessageLimit: 10,
      scheduledTaskLimit: -1,
      revision: 1,
    }),
  ).rejects.toMatchObject({ code: "profile_invalid" });
  expect(save).not.toHaveBeenCalled();
});
