import { expect, it } from "vitest";

import { McpUserError } from "./McpUserError";
import { McpUserRequest } from "./McpUserRequest";

const operationId = "op-1";
const scope = {
  managedDepartments: ["b", "a"],
  allDepartments: false,
  allProjects: true,
};
const roleFields = {
  name: "Lead",
  rank: 2,
  departmentBound: false,
  permissions: ["write"],
};
const membersState = { name: "Team", memberIds: ["u1"] };

function rejects(work: () => unknown): void {
  expect(work).toThrow(McpUserError);
}

it("parses list queries with defaults and a coerced limit", () => {
  expect(McpUserRequest.list(new URLSearchParams())).toEqual({ limit: 50 });
  expect(
    McpUserRequest.list(new URLSearchParams("text=a&limit=7&cursor=c")),
  ).toEqual({ text: "a", limit: 7, cursor: "c" });
  expect(McpUserRequest.userList(new URLSearchParams("isActive=true"))).toEqual(
    { limit: 50, isActive: "true" },
  );
});

it("refuses repeated, unknown and out of range query parameters", () => {
  rejects(() => McpUserRequest.list(new URLSearchParams("text=a&text=b")));
  rejects(() => McpUserRequest.list(new URLSearchParams("other=a")));
  rejects(() => McpUserRequest.list(new URLSearchParams("limit=0")));
  rejects(() => McpUserRequest.userList(new URLSearchParams("isActive=maybe")));
});

it("parses a creation with its defaults", () => {
  expect(
    McpUserRequest.createUser({
      operationId,
      username: "ada",
      firstName: "Ada",
      lastName: "L",
      roleId: null,
    }),
  ).toEqual({
    operationId,
    username: "ada",
    firstName: "Ada",
    lastName: "L",
    email: null,
    roleId: null,
    isAdmin: false,
    departmentIds: [],
  });
  rejects(() =>
    McpUserRequest.createUser({
      operationId,
      username: "ada",
      firstName: "Ada",
      lastName: "L",
      roleId: null,
      password: "secret",
    }),
  );
  rejects(() =>
    McpUserRequest.createUser({
      operationId,
      username: "ada",
      firstName: "Ada",
      lastName: "L",
      roleId: null,
      departmentIds: ["a", "a"],
    }),
  );
});

it("requires a profile change to name a field and its read value", () => {
  const request = McpUserRequest.updateUser({
    operationId,
    firstName: "A",
    expected: { firstName: "B" },
  });
  expect(request.firstName).toBe("A");
  rejects(() => McpUserRequest.updateUser({ operationId, expected: {} }));
  rejects(() =>
    McpUserRequest.updateUser({ operationId, email: null, expected: {} }),
  );
  rejects(() => McpUserRequest.updateUser("nothing"));
});

it("parses the account state changes", () => {
  expect(
    McpUserRequest.active({
      operationId,
      isActive: false,
      expected: { isActive: true },
      confirmation: "DELETE",
    }).isActive,
  ).toBe(false);
  expect(McpUserRequest.reset({ operationId }).operationId).toBe(operationId);
  expect(
    McpUserRequest.departments({
      operationId,
      departmentIds: ["a"],
      expected: { departmentIds: [] },
    }).departmentIds,
  ).toEqual(["a"]);
  expect(
    McpUserRequest.scope({ operationId, scope, expected: { scope } }).scope,
  ).toEqual(scope);
  expect(
    McpUserRequest.administrator({
      operationId,
      isAdmin: true,
      expected: { isAdmin: false },
    }).isAdmin,
  ).toBe(true);
});

it("parses role assignments and role bodies", () => {
  expect(
    McpUserRequest.assign({
      operationId,
      targetType: "group",
      targetId: "g",
      expectedAssignments: [{ userId: "u", roleId: null }],
    }).targetType,
  ).toBe("group");
  expect(McpUserRequest.roleCreate({ operationId, ...roleFields }).name).toBe(
    "Lead",
  );
  expect(
    McpUserRequest.roleUpdate({
      operationId,
      rank: 3,
      expected: roleFields,
    }).rank,
  ).toBe(3);
  expect(
    McpUserRequest.roleDelete({ operationId, expected: roleFields }).expected,
  ).toEqual(roleFields);
  rejects(() =>
    McpUserRequest.roleCreate({
      operationId,
      ...roleFields,
      permissions: ["write", "write"],
    }),
  );
  rejects(() =>
    McpUserRequest.roleCreate({
      operationId,
      ...roleFields,
      permissions: ["fly"],
    }),
  );
});

it("parses department and group bodies", () => {
  expect(McpUserRequest.departmentCreate({ operationId, name: "D" }).name).toBe(
    "D",
  );
  expect(
    McpUserRequest.departmentUpdate({
      operationId,
      name: "E",
      expected: { name: "D" },
    }).name,
  ).toBe("E");
  expect(
    McpUserRequest.membersDelete({ operationId, expected: membersState })
      .expected,
  ).toEqual(membersState);
  expect(
    McpUserRequest.groupCreate({ operationId, name: "G", memberIds: ["u"] })
      .memberIds,
  ).toEqual(["u"]);
  expect(
    McpUserRequest.groupUpdate({ operationId, expected: membersState })
      .operationId,
  ).toBe(operationId);
  rejects(() => McpUserRequest.groupCreate({ operationId, name: "G" }));
});
