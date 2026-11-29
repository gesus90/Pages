import { expect, it, vi } from "vitest";

import { McpProjectContext } from "./McpProjectContext";
import { McpProjectWriteService } from "./McpProjectWriteService";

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
  name: "Old",
  description: "Old description",
  status: "active",
  progress: 40,
  startDate: "2026-01-01",
  targetDate: "2026-02-01",
  notes: "Old notes",
  managerId: "u1",
  hasIcon: false,
  departments: [],
};

function createContext(
  overrides: Record<string, unknown> = {},
): McpProjectContext {
  return new McpProjectContext(
    actor,
    double<McpProjectDependencies>({
      projects: {
        getById: vi.fn(async () => project),
        findMembers: vi.fn(async () => [{ userId: "u1", username: "alice" }]),
        findGoals: vi.fn(async () => []),
        findTags: vi.fn(async () => []),
        findEvents: vi.fn(async () => []),
        findIntegration: vi.fn(async () => null),
        create: vi.fn(async () => undefined),
        createFromTemplate: vi.fn(async () => undefined),
        updateDetails: vi.fn(async () => undefined),
        setTags: vi.fn(async () => undefined),
        setDepartments: vi.fn(async () => undefined),
        saveTemplate: vi.fn(async () => undefined),
        findTemplates: vi.fn(async () => [
          { id: "t1", name: "Tpl", projectId: "p1" },
        ]),
        replaceIcon: vi.fn(async () => undefined),
        ...overrides,
      },
      users: { getById: vi.fn(async () => null) },
      tasks: { findEligibleAssignees: vi.fn(async () => []) },
      events: { publish: vi.fn() },
    }),
  );
}

const service = new McpProjectWriteService();

it("creates a project with the defaults", async () => {
  const context = createContext();

  await service.create(context, { name: "New" });

  expect(context.services.projects.create).toHaveBeenCalledWith(
    actor,
    expect.objectContaining({
      name: "New",
      description: "",
      status: "planned",
      departmentIds: [],
      ownerId: "actor",
    }),
    { requireReadable: true },
  );
});

it("creates a project from a template", async () => {
  const context = createContext();

  await service.create(context, {
    name: "New",
    description: " text ",
    status: "paused",
    departmentIds: ["d1"],
    templateId: "t1",
  });

  expect(context.services.projects.createFromTemplate).toHaveBeenCalledWith(
    actor,
    "t1",
    expect.objectContaining({
      description: "text",
      status: "paused",
      departmentIds: ["d1"],
    }),
    { requireReadable: true },
  );
});

it("changes only the tags", async () => {
  const context = createContext();

  await service.patch(context, "p1", { tags: ["x"] });

  expect(context.services.projects.updateDetails).not.toHaveBeenCalled();
  expect(context.services.projects.setTags).toHaveBeenCalledWith(actor, "p1", [
    "x",
  ]);
  expect(context.services.projects.setDepartments).not.toHaveBeenCalled();
});

it("replaces the details, keeping what the request leaves out", async () => {
  const context = createContext();

  await service.patch(context, "p1", { name: "New", startDate: null });

  expect(context.services.projects.updateDetails).toHaveBeenCalledWith(
    actor,
    "p1",
    {
      name: "New",
      description: "Old description",
      status: "active",
      notes: "Old notes",
      progress: 40,
      managerId: "u1",
      startDate: null,
      targetDate: "2026-02-01",
    },
  );
});

it("applies every named detail", async () => {
  const context = createContext();

  await service.patch(context, "p1", {
    name: "N",
    description: "D",
    status: "paused",
    notes: "No",
    startDate: "2026-03-01",
    targetDate: null,
    manager: "ALICE",
  });

  expect(context.services.projects.updateDetails).toHaveBeenCalledWith(
    actor,
    "p1",
    {
      name: "N",
      description: "D",
      status: "paused",
      notes: "No",
      progress: 40,
      managerId: "u1",
      startDate: "2026-03-01",
      targetDate: null,
    },
  );
});

it("removes the manager", async () => {
  const context = createContext();

  await service.patch(context, "p1", { manager: null });

  expect(context.services.projects.updateDetails).toHaveBeenCalledWith(
    actor,
    "p1",
    expect.objectContaining({ managerId: null }),
  );
});

it("refuses a visible person outside the team as manager", async () => {
  const context = new McpProjectContext(actor, {
    ...createContext().services,
    tasks: {
      findEligibleAssignees: vi.fn(async () => [
        double<User>({ id: "u9", username: "dave" }),
      ]),
    },
  });

  await expect(
    service.patch(context, "p1", { manager: "dave" }),
  ).rejects.toMatchObject({ code: "invalid_request" });
});

it("refuses an unknown person as manager", async () => {
  await expect(
    service.patch(createContext(), "p1", { manager: "ghost" }),
  ).rejects.toMatchObject({ code: "not_found" });
});

it("sets the departments and announces the access change", async () => {
  const context = createContext();

  await service.patch(context, "p1", { departmentIds: ["d1"] });

  expect(context.services.projects.setDepartments).toHaveBeenCalledWith(
    actor,
    "p1",
    ["d1"],
  );
  expect(context.services.events.publish).toHaveBeenCalledTimes(1);
});

it("saves the template and names it", async () => {
  expect(await service.saveTemplate(createContext(), "p1")).toEqual({
    id: "t1",
    name: "Tpl",
  });
});

it("answers not found when no template exists after saving", async () => {
  const context = createContext({ findTemplates: vi.fn(async () => []) });

  await expect(service.saveTemplate(context, "p1")).rejects.toMatchObject({
    code: "not_found",
  });
});

it("replaces the icon", async () => {
  const context = createContext();
  const image = Buffer.from("x");

  await service.replaceIcon(context, "p1", {
    mimeType: "image/png",
    data: image,
  });

  expect(context.services.projects.replaceIcon).toHaveBeenCalledWith(
    actor,
    "p1",
    { data: image, filename: "project-icon", mimeType: "image/png" },
  );
});
