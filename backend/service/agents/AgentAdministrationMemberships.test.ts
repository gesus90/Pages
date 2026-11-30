import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireAgentConfirmation } from "./AgentConfirmation";
import {
  renameAdminDepartment,
  setAdminDepartments,
  setAdminUserName,
  updateAdminGroup,
} from "./AgentAdministrationMemberships";

import type { AgentAdministrationContext } from "./AgentAdministrationContext";

vi.mock("./AgentConfirmation", () => ({ requireAgentConfirmation: vi.fn() }));

const confirm = vi.mocked(requireAgentConfirmation);

const account = {
  userId: "u1",
  firstName: "Ann",
  lastName: "Lee",
  departments: ["d2", "d1"],
};
const group = { id: "g1", name: "Team", memberIds: ["u2", "u1"] };

const listUsers = vi.fn();
const updateProfile = vi.fn();
const setMemberships = vi.fn();
const saveDepartment = vi.fn();
const saveGroup = vi.fn();

const context = {
  database: "db",
  actor: { id: "admin" },
  snapshot: {
    accounts: [account],
    departments: [{ id: "d1", name: "Dept" }],
  },
  repository: { groups: () => ({ findAll: async () => [group] }) },
  administration: { listUsers, updateProfile, setMemberships, saveDepartment },
  groups: { saveGroup },
} as unknown as AgentAdministrationContext;

beforeEach(() => {
  vi.clearAllMocks();
  listUsers.mockResolvedValue([
    { id: "u1", username: "ann", email: "ann@example.test" },
  ]);
});

describe("setAdminUserName", () => {
  const base = {
    userId: "u1",
    firstName: "Anna",
    lastName: "Lee",
    expectedFirstName: "Ann",
    expectedLastName: "Lee",
  };

  it("updates the profile of a changed name", async () => {
    expect(await setAdminUserName(context, base)).toEqual({
      id: "u1",
      targetType: "person",
      changed: true,
      affectedUserIds: ["u1"],
    });
    expect(updateProfile).toHaveBeenCalledWith("admin", "u1", {
      username: "ann",
      email: "ann@example.test",
      firstName: "Anna",
      lastName: "Lee",
    });
  });

  it("changes only the surname when the first name is the same", async () => {
    const result = await setAdminUserName(context, {
      ...base,
      firstName: "Ann",
      lastName: "Lake",
    });
    expect(result.changed).toBe(true);
  });

  it("does nothing when the name is the same", async () => {
    const result = await setAdminUserName(context, {
      ...base,
      firstName: "Ann",
    });
    expect(result).toMatchObject({ changed: false, affectedUserIds: [] });
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it("fails for a missing directory entry or a stale state", async () => {
    listUsers.mockResolvedValue([]);
    await expect(setAdminUserName(context, base)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      setAdminUserName(context, { ...base, expectedFirstName: "Other" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("setAdminDepartments", () => {
  const base = {
    userId: "u1",
    departmentIds: ["d1", "d2"],
    expectedDepartmentIds: ["d1", "d2"],
  };

  it("does nothing for the same set", async () => {
    expect(await setAdminDepartments(context, base)).toMatchObject({
      changed: false,
      affectedUserIds: [],
    });
    expect(setMemberships).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("adds a department without confirmation", async () => {
    const result = await setAdminDepartments(context, {
      ...base,
      departmentIds: ["d1", "d2", "d3"],
    });
    expect(result.changed).toBe(true);
    expect(setMemberships).toHaveBeenCalledWith("admin", "u1", [
      "d1",
      "d2",
      "d3",
    ]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("confirms the removal of a department", async () => {
    await setAdminDepartments(context, {
      ...base,
      departmentIds: ["d1"],
      confirmation: "yes",
    });
    expect(confirm).toHaveBeenCalledWith("db", "admin", "yes");
  });
});

describe("updateAdminGroup", () => {
  const base = {
    groupId: "g1",
    name: "Team",
    memberIds: ["u1", "u2"],
    expectedName: "Team",
    expectedMemberIds: ["u1", "u2"],
  };

  it("does nothing for an unchanged group", async () => {
    const result = await updateAdminGroup(context, base);
    expect(result).toEqual({
      id: "g1",
      targetType: "group",
      changed: false,
      affectedUserIds: ["u1", "u2"],
    });
    expect(saveGroup).not.toHaveBeenCalled();
  });

  it("saves a renamed group or new member set", async () => {
    expect(
      (await updateAdminGroup(context, { ...base, name: "New" })).changed,
    ).toBe(true);
    const added = await updateAdminGroup(context, {
      ...base,
      memberIds: ["u1", "u2", "u3"],
    });
    expect(added.affectedUserIds).toEqual(["u1", "u2", "u3"]);
    expect(saveGroup).toHaveBeenCalledTimes(2);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("confirms the removal of a member", async () => {
    await updateAdminGroup(context, {
      ...base,
      memberIds: ["u1"],
      confirmation: "yes",
    });
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("rejects an unknown group and a stale state", async () => {
    await expect(
      updateAdminGroup(context, { ...base, groupId: "other" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      updateAdminGroup(context, { ...base, expectedName: "Old" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      updateAdminGroup(context, { ...base, expectedMemberIds: ["u1"] }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("renameAdminDepartment", () => {
  const base = { departmentId: "d1", name: "Dept", expectedName: "Dept" };

  it("renames a department and skips an unchanged name", async () => {
    expect(
      await renameAdminDepartment(context, { ...base, name: "New" }),
    ).toEqual({
      id: "d1",
      targetType: "department",
      changed: true,
      affectedUserIds: [],
    });
    expect(saveDepartment).toHaveBeenCalledWith("admin", {
      id: "d1",
      name: "New",
    });
    expect((await renameAdminDepartment(context, base)).changed).toBe(false);
    expect(saveDepartment).toHaveBeenCalledTimes(1);
  });

  it("rejects an unknown department", async () => {
    await expect(
      renameAdminDepartment(context, { ...base, departmentId: "x" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
