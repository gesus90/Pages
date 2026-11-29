import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import { PersonColorService } from "./PersonColorService";

import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";

const mocks = vi.hoisted(() => ({ canChange: vi.fn() }));

vi.mock("@/backend/auth/UserPolicyService", () => ({
  UserPolicyService: class {
    public canChange = mocks.canChange;
  },
}));

const ADMIN_ACCESS = {
  userId: "admin",
  isActive: true,
};

function setup(accounts: readonly Record<string, unknown>[]): {
  readonly service: PersonColorService;
  readonly setColor: ReturnType<typeof vi.fn>;
  readonly invalidateUsers: ReturnType<typeof vi.fn>;
} {
  const setColor = vi.fn(() => Promise.resolve());
  const invalidateUsers = vi.fn();
  const repository = {
    snapshot: () => Promise.resolve({ accounts }),
    employees: () => ({ identities: () => ({ setColor }) }),
  };
  const authorization = {
    ...repository,
    transaction: (work: (value: typeof repository) => Promise<void>) =>
      work(repository),
  } as unknown as AuthorizationRepository;
  return {
    service: new PersonColorService(authorization, { invalidateUsers }),
    setColor,
    invalidateUsers,
  };
}

it("stores the own color and clears it for empty input", async () => {
  const { service, setColor, invalidateUsers } = setup([]);

  await service.setOwn("u1", "#EF4444");
  await service.setOwn("u1", null);
  await service.setOwn("u1", undefined);
  await service.setOwn("u1", "");

  expect(setColor.mock.calls).toEqual([
    ["u1", "#ef4444"],
    ["u1", null],
    ["u1", null],
    ["u1", null],
  ]);
  expect(invalidateUsers).toHaveBeenCalledTimes(4);
});

it("rejects a color outside the palette", async () => {
  const { service, setColor } = setup([]);

  await expect(service.setOwn("u1", "plaid")).rejects.toBeInstanceOf(
    AgentEmployeeError,
  );
  expect(setColor).not.toHaveBeenCalled();
});

it("forbids an inactive or unknown actor and a missing target", async () => {
  mocks.canChange.mockReturnValue(true);
  const inactive = setup([
    { ...ADMIN_ACCESS, isActive: false },
    { userId: "t" },
  ]);
  const missingTarget = setup([ADMIN_ACCESS]);

  await expect(
    inactive.service.set("admin", "t", "#ef4444"),
  ).rejects.toMatchObject({ code: "forbidden" });
  await expect(
    missingTarget.service.set("admin", "t", "#ef4444"),
  ).rejects.toBeInstanceOf(AgentEmployeeError);
  await expect(
    missingTarget.service.set("ghost", "admin", "#ef4444"),
  ).rejects.toBeInstanceOf(AgentEmployeeError);
  expect(inactive.invalidateUsers).not.toHaveBeenCalled();
});

it("forbids a change the policy refuses", async () => {
  mocks.canChange.mockReturnValue(false);
  const refused = setup([ADMIN_ACCESS, { userId: "t", isActive: true }]);

  await expect(
    refused.service.set("admin", "t", "#ef4444"),
  ).rejects.toBeInstanceOf(AgentEmployeeError);
  expect(refused.setColor).not.toHaveBeenCalled();
});

it("sets the color of another account the policy allows", async () => {
  mocks.canChange.mockReturnValue(true);
  const allowed = setup([ADMIN_ACCESS, { userId: "t", isActive: true }]);

  await allowed.service.set("admin", "t", "#3b82f6");

  expect(allowed.setColor).toHaveBeenCalledWith("t", "#3b82f6");
  expect(allowed.invalidateUsers).toHaveBeenCalledTimes(1);
});
