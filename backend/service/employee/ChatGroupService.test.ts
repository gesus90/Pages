import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { VIRTUAL_GROUP_NAME_LENGTH } from "@/definition/VirtualChat";

import { ChatGroupService } from "./ChatGroupService";

import type { EmployeeStore } from "@/backend/database/repositories/employee/EmployeeStore";
import type { User } from "@/definition/User";

const person = { id: "me" } as unknown as User;
const at = new Date("2026-01-01T00:00:00.000Z");

function setup(fixed = true): {
  service: ChatGroupService;
  groups: Record<string, ReturnType<typeof vi.fn>>;
  contacts: Record<string, ReturnType<typeof vi.fn>>;
} {
  const groups = {
    create: vi.fn(async () => undefined),
    list: vi.fn(async () => [{ id: "g1" }, { id: "g2" }]),
    memberIds: vi.fn(async () => ["m1"]),
    addMember: vi.fn(async () => undefined),
    touch: vi.fn(async () => true),
  };
  const contacts = {
    list: vi.fn(async () => [{ contactId: "m1" }, { contactId: "m2" }]),
    touch: vi.fn(async () => true),
  };
  const store = {
    groups: () => groups,
    contacts: () => contacts,
  } as unknown as EmployeeStore;
  const service = new ChatGroupService(
    fixed ? { store, now: () => at, createId: () => "new-id" } : { store },
  );
  return { service, groups, contacts };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof AgentEmployeeError ? error.code : "other";
  }
  return undefined;
}

it("creates a group with trimmed text and unique members", async () => {
  const { service, groups } = setup();

  const id = await service.create(person, {
    name: " Team ",
    description: undefined,
    memberIds: ["m1", "m2", "m1"],
  });

  expect(id).toBe("new-id");
  expect(groups["create"]).toHaveBeenCalledWith("me", {
    id: "new-id",
    name: "Team",
    description: "",
    memberIds: ["m1", "m2"],
    createdAt: at.toISOString(),
  });
});

it("creates a group with a generated id and the current time", async () => {
  const { service } = setup(false);

  const id = await service.create(person, {
    name: "Team",
    description: "About",
    memberIds: ["m1"],
  });

  expect(id).toMatch(/^[0-9a-f-]{36}$/u);
});

it("rejects invalid group input", async () => {
  const { service } = setup();
  const base = { name: "Team", description: "", memberIds: ["m1"] };
  const inputs = [
    { ...base, name: 5 },
    { ...base, name: " " },
    { ...base, name: "x".repeat(VIRTUAL_GROUP_NAME_LENGTH + 1) },
    { ...base, memberIds: "m1" },
    { ...base, memberIds: [] },
    { ...base, memberIds: Array.from({ length: 501 }, (_, i) => `m${i}`) },
    { ...base, memberIds: [1] },
    { ...base, memberIds: ["stranger"] },
  ];

  for (const input of inputs)
    expect(await codeOf(service.create(person, input))).toBe("invalidInput");
});

it("finds only a group of the person", async () => {
  const { service } = setup();

  expect(await service.find(person, "g2")).toEqual({ id: "g2" });
  expect(await service.find(person, "other")).toBeNull();
  expect(await codeOf(service.find(person, ""))).toBe("invalidInput");
  expect(await codeOf(service.find(person, 3))).toBe("invalidInput");
});

it("adds a member once", async () => {
  const { service, groups } = setup();

  await service.addMember(person, "g1", "m2");
  await service.addMember(person, "g1", "m1");

  expect(groups["addMember"]).toHaveBeenCalledTimes(1);
  expect(groups["addMember"]).toHaveBeenCalledWith(
    "me",
    "g1",
    "m2",
    at.toISOString(),
  );
});

it("refuses a member for an unknown group or outside the list", async () => {
  const { service, groups } = setup();

  expect(await codeOf(service.addMember(person, "g1", "stranger"))).toBe(
    "invalidInput",
  );
  groups["memberIds"]?.mockResolvedValueOnce(null);
  expect(await codeOf(service.addMember(person, "g1", "m2"))).toBe("notFound");
});

it("records the activity of a group or a participant", async () => {
  const { service, groups, contacts } = setup();

  await service.recordActivity(person, { kind: "group", id: "g1" });
  await service.recordActivity(person, { kind: "participant", id: "a1" });

  expect(groups["touch"]).toHaveBeenCalledWith("me", "g1", at.toISOString());
  expect(contacts["touch"]).toHaveBeenCalledWith("me", "a1", at.toISOString());
  contacts["touch"]?.mockResolvedValueOnce(false);
  expect(
    await codeOf(
      service.recordActivity(person, { kind: "participant", id: "a1" }),
    ),
  ).toBe("notFound");
});
