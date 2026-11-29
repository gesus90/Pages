import { expect, it, vi } from "vitest";

import {
  ProjectAccessDeniedError,
  ProjectNotFoundError,
} from "@/backend/error/ProjectErrors";

import { McpProjectContext } from "./McpProjectContext";
import { McpProjectError } from "./McpProjectError";

import type { User } from "@/definition/User";
import type { McpProjectDependencies } from "./McpProjectContext";

/** Stands in for a value whose other members the test never reaches. */
function double<Target>(value: unknown): Target {
  return value as Target;
}

const actor: User = {
  id: "actor",
  username: "actor",
  displayName: "Actor",
  role: "admin",
  isActive: true,
  mustChangePassword: false,
};

const project = { id: "p1", name: "Project" };
const members = [{ userId: "u1", username: "Alice", displayName: "A" }];

function createServices(
  projects: Record<string, unknown> = {},
  other: Record<string, unknown> = {},
): McpProjectDependencies {
  return double<McpProjectDependencies>({
    projects: {
      getById: vi.fn(async () => project),
      findMembers: vi.fn(async () => members),
      findGoals: vi.fn(async () => ["goal"]),
      findTags: vi.fn(async () => ["tag"]),
      findEvents: vi.fn(async () => ["event"]),
      findIntegration: vi.fn(async () => null),
      readArchived: vi.fn(async () => ({ project: { id: "old" } })),
      ...projects,
    },
    users: { getById: vi.fn(async () => null) },
    tasks: { findEligibleAssignees: vi.fn(async () => []) },
    events: { publish: vi.fn() },
    gitHub: {},
    ...other,
  });
}

it("reads a running project with its contents", async () => {
  const context = new McpProjectContext(actor, createServices());

  expect(await context.state("p1")).toEqual({
    project,
    isArchived: false,
    members,
    goals: ["goal"],
    tags: ["tag"],
    events: ["event"],
    integration: null,
  });
});

it("falls back to the archive for a project that is not running", async () => {
  const services = createServices({
    getById: vi.fn(async () => {
      throw new ProjectNotFoundError();
    }),
  });
  const context = new McpProjectContext(actor, services);

  expect(await context.state("old")).toEqual({
    project: { id: "old" },
    isArchived: true,
  });
});

it("passes on any other failure of the project read", async () => {
  const services = createServices({
    getById: vi.fn(async () => {
      throw new ProjectAccessDeniedError();
    }),
  });
  const context = new McpProjectContext(actor, services);

  await expect(context.state("p1")).rejects.toBeInstanceOf(
    ProjectAccessDeniedError,
  );
});

it("requires a visible project", async () => {
  const services = createServices();
  const context = new McpProjectContext(actor, services);

  await context.requireVisible("p1");

  expect(services.projects.getById).toHaveBeenCalledWith(actor, "p1");
});

it("names a person or none", async () => {
  const getById = vi
    .fn()
    .mockResolvedValueOnce({ username: "bob", displayName: "Bob" })
    .mockResolvedValueOnce(null);
  const context = new McpProjectContext(
    actor,
    createServices({}, { users: { getById } }),
  );

  expect(await context.person(null)).toBeNull();
  expect(await context.person("u2")).toEqual({
    username: "bob",
    displayName: "Bob",
  });
  expect(await context.person("gone")).toBeNull();
});

it("finds a member by username ignoring case and spaces", async () => {
  const context = new McpProjectContext(actor, createServices());

  expect(await context.findMember("p1", "  alice ")).toBe("u1");
  expect(await context.findMember("p1", "nobody")).toBeNull();
});

it("resolves a candidate that is already a member", async () => {
  const services = createServices();
  const context = new McpProjectContext(actor, services);

  expect(await context.requireCandidate("p1", "alice")).toBe("u1");
  expect(services.tasks.findEligibleAssignees).not.toHaveBeenCalled();
});

it("resolves an eligible person and rejects an unknown one", async () => {
  const services = createServices(
    {},
    {
      tasks: {
        findEligibleAssignees: vi.fn(async () => [
          { id: "u9", username: "Carol" },
        ]),
      },
    },
  );
  const context = new McpProjectContext(actor, services);

  expect(await context.requireCandidate("p1", "carol")).toBe("u9");
  await expect(context.requireCandidate("p1", "dave")).rejects.toEqual(
    new McpProjectError("not_found"),
  );
});

it("announces an access change", () => {
  const services = createServices();
  new McpProjectContext(actor, services).announceAccessChange("p1");

  expect(services.events.publish).toHaveBeenCalledWith({
    type: "project.access.changed",
    id: "p1",
  });
});
