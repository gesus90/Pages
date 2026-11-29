import { expect, it, vi } from "vitest";

import { McpProjectContext } from "./McpProjectContext";
import { McpProjectLifecycleService } from "./McpProjectLifecycleService";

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

function createContext(canArchive = true): McpProjectContext {
  return new McpProjectContext(
    actor,
    double<McpProjectDependencies>({
      projects: {
        getById: vi.fn(async () => ({ id: "p1", name: "P", status: "active" })),
        permissions: vi.fn(async () => ({ canArchive })),
        archive: vi.fn(async () => undefined),
        describeDeletion: vi.fn(async () => ({ scope: true })),
        deletePermanently: vi.fn(async () => undefined),
      },
      events: { publish: vi.fn() },
    }),
  );
}

it("asks before archiving", async () => {
  const context = createContext();

  expect(
    await new McpProjectLifecycleService().archive(context, "p1", {}),
  ).toEqual({
    confirmationRequired: true,
    project: { id: "p1", name: "P", status: "active" },
  });
  expect(context.services.projects.archive).not.toHaveBeenCalled();
});

it("archives after confirmation and announces it", async () => {
  const context = createContext();

  expect(
    await new McpProjectLifecycleService().archive(context, "p1", {
      confirmed: true,
    }),
  ).toEqual({ archived: true });
  expect(context.services.events.publish).toHaveBeenCalledWith({
    type: "project.access.changed",
    id: "p1",
  });
});

it("refuses archiving without the right", async () => {
  await expect(
    new McpProjectLifecycleService().archive(createContext(false), "p1", {
      confirmed: true,
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("describes a deletion before it happens", async () => {
  const context = createContext();

  expect(
    await new McpProjectLifecycleService().delete(context, "p1", {}),
  ).toEqual({ confirmationRequired: true, scope: { scope: true } });
  expect(context.services.projects.deletePermanently).not.toHaveBeenCalled();
});

it("deletes after confirmation and announces it", async () => {
  const context = createContext();

  expect(
    await new McpProjectLifecycleService().delete(context, "p1", {
      confirmed: true,
    }),
  ).toEqual({ deleted: true });
  expect(context.services.projects.deletePermanently).toHaveBeenCalledWith(
    actor,
    "p1",
  );
  expect(context.services.events.publish).toHaveBeenCalledTimes(1);
});
