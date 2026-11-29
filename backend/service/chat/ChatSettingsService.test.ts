import { expect, it, vi } from "vitest";

import { ChatSettingsService } from "./ChatSettingsService";

import type { User } from "@/definition/User";

const state = vi.hoisted(() => ({ isAdministrator: true }));

vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    /** Returns the configured administrator status. */
    public isAdministrator(): boolean {
      return state.isAdministrator;
    }
  },
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = doubleOf<User>({ id: "u1" });

function serviceOf(systemInstruction: string | null): {
  service: ChatSettingsService;
  save: ReturnType<typeof vi.fn>;
} {
  const save = vi.fn(async () => undefined);
  const service = new ChatSettingsService(
    doubleOf({ read: vi.fn(async () => ({ systemInstruction })), save }),
    doubleOf({ getContext: vi.fn(async () => ({})) }),
  );
  return { service, save };
}

it("returns the stored supplement", async () => {
  state.isAdministrator = true;

  expect(await serviceOf("Hi").service.instruction()).toBe("Hi");
});

it("describes the settings for an administrator", async () => {
  state.isAdministrator = true;

  expect(await serviceOf("Hi").service.administration(actor)).toEqual({
    systemInstruction: "Hi",
    isDefaultInstruction: false,
  });
  expect(await serviceOf(null).service.administration(actor)).toEqual({
    systemInstruction: "",
    isDefaultInstruction: true,
  });
});

it("denies a person who is no administrator", async () => {
  state.isAdministrator = false;
  const { service, save } = serviceOf(null);

  await expect(service.administration(actor)).rejects.toThrow(
    "not allowed to change",
  );
  await expect(
    service.update(actor, { systemInstruction: "x" }),
  ).rejects.toThrow("not allowed to change");
  expect(save).not.toHaveBeenCalled();
});

it("saves a trimmed supplement and removes an empty one", async () => {
  state.isAdministrator = true;
  const { service, save } = serviceOf(null);

  await service.update(actor, { systemInstruction: "  Be kind  " });
  await service.update(actor, { systemInstruction: "   " });
  await service.update(actor, { systemInstruction: null });

  expect(save.mock.calls).toEqual([
    [{ systemInstruction: "Be kind" }],
    [{ systemInstruction: null }],
    [{ systemInstruction: null }],
  ]);
});

it("rejects a too long supplement and one with credentials", async () => {
  state.isAdministrator = true;
  const { service } = serviceOf(null);

  await expect(
    service.update(actor, { systemInstruction: "x".repeat(20_001) }),
  ).rejects.toMatchObject({ code: "invalidSetting" });
  await expect(
    service.update(actor, {
      systemInstruction: "password: hunter2hunter2 api_key=sk-abcdefghijklmnop",
    }),
  ).rejects.toMatchObject({ code: "credentialsInText" });
});
