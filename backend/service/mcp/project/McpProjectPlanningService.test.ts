import { expect, it, vi } from "vitest";

import { McpProjectContext } from "./McpProjectContext";
import { McpProjectPlanningService } from "./McpProjectPlanningService";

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

const project = {
  id: "p1",
  name: "P",
  description: "",
  status: "active",
  startDate: null,
  targetDate: null,
  notes: "",
  managerId: null,
  hasIcon: false,
  departments: [],
};

function createContext(
  overrides: Record<string, unknown> = {},
  eligible: readonly unknown[] = [],
): McpProjectContext {
  return new McpProjectContext(
    actor,
    double<McpProjectDependencies>({
      projects: {
        getById: vi.fn(async () => project),
        findMembers: vi.fn(async () => [{ userId: "u1", username: "alice" }]),
        findGoals: vi.fn(async () => [
          { id: "g1", title: "Goal", isDone: false },
        ]),
        findTags: vi.fn(async () => []),
        findEvents: vi.fn(async () => [{ id: "e1" }]),
        findIntegration: vi.fn(async () => null),
        addMember: vi.fn(async () => undefined),
        updateMemberRole: vi.fn(async () => undefined),
        removeMember: vi.fn(async () => undefined),
        createGoal: vi.fn(async () => undefined),
        updateGoal: vi.fn(async () => undefined),
        deleteGoal: vi.fn(async () => undefined),
        createEvent: vi.fn(async () => undefined),
        archiveEvent: vi.fn(async () => undefined),
        ...overrides,
      },
      users: { getById: vi.fn(async () => null) },
      tasks: { findEligibleAssignees: vi.fn(async () => eligible) },
    }),
  );
}

const service = new McpProjectPlanningService();

it("changes the role of an existing member", async () => {
  const context = createContext();

  await service.setMember(context, "p1", { username: "Alice", role: "viewer" });

  expect(context.services.projects.updateMemberRole).toHaveBeenCalledWith(
    actor,
    "p1",
    "u1",
    "viewer",
  );
});

it("adds an eligible person to the team", async () => {
  const context = createContext({}, [{ id: "u7", username: "carol" }]);

  await service.setMember(context, "p1", { username: "carol", role: "member" });

  expect(context.services.projects.addMember).toHaveBeenCalledWith(
    actor,
    "p1",
    "u7",
    "member",
  );
});

it("removes a member and rejects a stranger", async () => {
  const context = createContext();

  await service.removeMember(context, "p1", "alice");
  await expect(
    service.removeMember(context, "p1", "zed"),
  ).rejects.toMatchObject({ code: "not_found" });

  expect(context.services.projects.removeMember).toHaveBeenCalledWith(
    actor,
    "p1",
    "u1",
  );
});

it("creates a goal", async () => {
  const context = createContext();

  await service.createGoal(context, "p1", "New");

  expect(context.services.projects.createGoal).toHaveBeenCalledWith(
    actor,
    "p1",
    "New",
  );
});

it("marks a goal done and keeps its title", async () => {
  const context = createContext();

  await service.setGoalDone(context, { projectId: "p1", goalId: "g1" }, true);

  expect(context.services.projects.updateGoal).toHaveBeenCalledWith(
    actor,
    "p1",
    "g1",
    { isDone: true, title: "Goal" },
  );
  await expect(
    service.setGoalDone(context, { projectId: "p1", goalId: "x" }, true),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("deletes a goal of the project only", async () => {
  const context = createContext();

  await service.deleteGoal(context, "p1", "g1");
  await expect(service.deleteGoal(context, "p1", "x")).rejects.toMatchObject({
    code: "not_found",
  });

  expect(context.services.projects.deleteGoal).toHaveBeenCalledTimes(1);
});

it("creates a date with defaults", async () => {
  const context = createContext();

  await service.createEvent(context, "p1", { title: "T", date: "2026-01-01" });

  expect(context.services.projects.createEvent).toHaveBeenCalledWith(
    actor,
    "p1",
    {
      description: "",
      eventDate: "2026-01-01",
      eventTime: null,
      title: "T",
      type: "general",
    },
  );
});

it("creates a date with all fields", async () => {
  const context = createContext();

  await service.createEvent(context, "p1", {
    title: "T",
    date: "2026-01-01",
    time: "10:00",
    type: "meeting",
    description: "D",
  });

  expect(context.services.projects.createEvent).toHaveBeenCalledWith(
    actor,
    "p1",
    {
      description: "D",
      eventDate: "2026-01-01",
      eventTime: "10:00",
      title: "T",
      type: "meeting",
    },
  );
});

it("archives a date of the project only", async () => {
  const context = createContext();

  await service.archiveEvent(context, "p1", "e1");
  await expect(service.archiveEvent(context, "p1", "x")).rejects.toMatchObject({
    code: "not_found",
  });

  expect(context.services.projects.archiveEvent).toHaveBeenCalledTimes(1);
});
