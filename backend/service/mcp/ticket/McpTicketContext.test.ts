import { expect, it, vi } from "vitest";

import { WorkItemNotFoundError } from "@/backend/error/WorkItemErrors";

import { McpTicketContext } from "./McpTicketContext";

import type { Mock } from "vitest";
import type { McpTicketDependencies } from "./McpTicketContext";
import type { User } from "@/definition/User";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function person(id: string, username: string): User {
  return stub<User>({ id, username, displayName: `Name ${username}` });
}

interface Fixture {
  readonly context: McpTicketContext;
  readonly getByKey: Mock<(actor: User, key: string) => Promise<unknown>>;
  readonly getById: Mock<(actor: User, id: string) => Promise<unknown>>;
  readonly findAssigneesByProjects: Mock<() => Promise<Map<string, User[]>>>;
  readonly userById: Mock<(id: string) => Promise<User | null>>;
}

function fixture(): Fixture {
  const getByKey = vi.fn(async (actor: User, key: string) => ({ actor, key }));
  const getById = vi.fn(async (actor: User, id: string) => ({ actor, id }));
  const findEligibleAssignees = vi.fn(async () => [person("u2", "bob")]);
  const findAssigneesByProjects = vi.fn(
    async () =>
      new Map([
        ["p1", [person("u2", "bob"), person("u3", "Carl")]],
        ["p2", [person("u2", "bob")]],
      ]),
  );
  const findAll = vi.fn(async () => [{ id: "p1" }, { id: "p2" }]);
  const userById = vi.fn(async (id: string) =>
    id === "gone" ? null : person(id, "ada"),
  );
  const context = new McpTicketContext(
    person("actor", "actor"),
    stub<McpTicketDependencies>({
      tasks: {
        getByKey,
        getById,
        findEligibleAssignees,
        findAssigneesByProjects,
      },
      projects: { findAll },
      users: { getById: userById },
    }),
  );
  return { context, getByKey, getById, findAssigneesByProjects, userById };
}

it("reads a ticket by key in upper case or by id", async () => {
  const { context, getByKey, getById } = fixture();
  await context.ticket(" abc-12 ");
  expect(getByKey).toHaveBeenCalledWith(context.actor, "ABC-12");
  await context.ticket("0f3a");
  expect(getById).toHaveBeenCalledWith(context.actor, "0f3a");
});

it("treats an empty reference as unknown", async () => {
  const { context } = fixture();
  await expect(context.ticket("  ")).rejects.toBeInstanceOf(
    WorkItemNotFoundError,
  );
});

it("names a person once and answers null for none or a gone account", async () => {
  const { context, userById } = fixture();
  expect(await context.person(null)).toBeNull();
  expect(await context.person("u1")).toEqual({
    username: "ada",
    displayName: "Name ada",
  });
  await context.person("u1");
  expect(userById).toHaveBeenCalledTimes(1);
  expect(await context.person("gone")).toBeNull();
});

it("resolves visible people case-insensitively and loads them once", async () => {
  const { context, findAssigneesByProjects } = fixture();
  expect((await context.requireVisiblePerson(" CARL ")).id).toBe("u3");
  expect((await context.requireVisiblePerson("bob")).id).toBe("u2");
  expect(findAssigneesByProjects).toHaveBeenCalledTimes(1);
  expect(findAssigneesByProjects).toHaveBeenCalledWith(["p1", "p2"]);
  await expect(context.requireVisiblePerson("nobody")).rejects.toMatchObject({
    code: "not_found",
  });
});

it("accepts only people who may receive tickets of the project", async () => {
  const { context } = fixture();
  expect(await context.requireAssignablePerson("p1", "bob")).toBe("u2");
  await expect(
    context.requireAssignablePerson("p1", "carl"),
  ).rejects.toMatchObject({ code: "invalid_request" });
});
