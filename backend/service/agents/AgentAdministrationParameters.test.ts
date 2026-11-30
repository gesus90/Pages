import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  readAdminAssignments,
  readAdminBoolean,
  readAdminChanged,
  readAdminIds,
  readAdminName,
  readAdminParameters,
  readAdminPermissions,
  readAdminRole,
  readAdminScope,
  requireAdminCurrent,
} from "./AgentAdministrationParameters";

function invalid(action: () => unknown): void {
  expect(action).toThrow(AgentOperationError);
}

describe("readAdminParameters", () => {
  it("accepts the exact fields of a write and an optional confirmation", () => {
    const parameters = { operationId: "op", departmentId: "d", name: "n" };
    expect(
      readAdminParameters("admin.departments.rename", {
        ...parameters,
        expectedName: "x",
        confirmation: "c",
      }),
    ).toHaveProperty("name", "n");
  });

  it("rejects missing, unknown and malformed write fields", () => {
    invalid(() => readAdminParameters("admin.departments.create", {}));
    invalid(() =>
      readAdminParameters("admin.departments.create", {
        operationId: "op",
        name: "n",
        other: 1,
      }),
    );
    invalid(() =>
      readAdminParameters("admin.departments.create", {
        operationId: " ",
        name: "n",
      }),
    );
    invalid(() => readAdminParameters("admin.departments.create", []));
  });

  it("reads list parameters, treating missing input as empty", () => {
    expect(readAdminParameters("admin.roles.list", undefined)).toEqual({});
    expect(
      readAdminParameters("admin.roles.list", { cursor: "c", limit: 1 }),
    ).toEqual({ cursor: "c", limit: 1 });
    invalid(() => readAdminParameters("admin.roles.list", { projectId: "p" }));
  });

  it("requires a project for the member read", () => {
    expect(
      readAdminParameters("admin.projectMembers.read", { projectId: "p" }),
    ).toEqual({ projectId: "p" });
    invalid(() => readAdminParameters("admin.projectMembers.read", {}));
  });
});

describe("scalar readers", () => {
  it("reads names", () => {
    expect(readAdminName("  Anna ")).toBe("Anna");
    expect(readAdminName("  ", true)).toBe("");
    invalid(() => readAdminName("  "));
    invalid(() => readAdminName(5));
    invalid(() => readAdminName("a".repeat(201), true));
  });

  it("reads booleans without coercion", () => {
    expect(readAdminBoolean(false)).toBe(false);
    invalid(() => readAdminBoolean("true"));
  });

  it("reads sorted unique identifier sets", () => {
    expect(readAdminIds(["b", "a"])).toEqual(["a", "b"]);
    invalid(() => readAdminIds("a"));
    invalid(() => readAdminIds(["a", "a"]));
    invalid(() => readAdminIds(["a", "b"], 1));
    invalid(() => readAdminIds([1]));
  });

  it("reads known capabilities only", () => {
    expect(readAdminPermissions(["write", "milestones"])).toEqual([
      "milestones",
      "write",
    ]);
    invalid(() => readAdminPermissions("write"));
    invalid(() => readAdminPermissions(Array<string>(8).fill("write")));
    invalid(() => readAdminPermissions(["admin"]));
    invalid(() => readAdminPermissions(["write", "write"]));
  });

  it("compares the current state to the expected one", () => {
    expect(() => requireAdminCurrent(["a"], ["a"])).not.toThrow();
    expect(() => requireAdminCurrent("a", "b")).toThrow(
      expect.objectContaining({ code: "CONFLICT" }),
    );
  });
});

describe("structured readers", () => {
  it("reads a scope", () => {
    expect(
      readAdminScope({
        managedDepartments: ["b", "a"],
        allDepartments: true,
        allProjects: false,
      }),
    ).toEqual({
      managedDepartments: ["a", "b"],
      allDepartments: true,
      allProjects: false,
    });
    invalid(() => readAdminScope({ allDepartments: true }));
  });

  it("reads a role", () => {
    const role = {
      id: "r",
      name: " Role ",
      rank: 3,
      departmentBound: false,
      permissions: ["write"],
    };
    expect(readAdminRole(role)).toEqual({ ...role, name: "Role" });
    invalid(() => readAdminRole({ ...role, rank: "3" }));
    invalid(() => readAdminRole({ ...role, rank: 1.5 }));
    invalid(() => readAdminRole({ ...role, rank: -1 }));
    invalid(() => readAdminRole({ ...role, extra: 1 }));
  });

  it("reads and sorts assignments", () => {
    expect(
      readAdminAssignments([
        { userId: "b", roleId: null },
        { userId: "a", roleId: "r" },
      ]),
    ).toEqual([
      { userId: "a", roleId: "r" },
      { userId: "b", roleId: null },
    ]);
    invalid(() => readAdminAssignments("a"));
    invalid(() => readAdminAssignments(Array(101).fill({})));
    invalid(() =>
      readAdminAssignments([
        { userId: "a", roleId: null },
        { userId: "a", roleId: null },
      ]),
    );
  });

  it("narrows a saved result", () => {
    const result = {
      id: "i",
      targetType: "role",
      changed: true,
      affectedUserIds: ["b", "a"],
    };
    expect(readAdminChanged(result)).toEqual({
      ...result,
      affectedUserIds: ["a", "b"],
    });
    for (const targetType of ["person", "group", "department"])
      expect(readAdminChanged({ ...result, targetType }).targetType).toBe(
        targetType,
      );
    invalid(() => readAdminChanged({ ...result, targetType: "other" }));
  });
});
