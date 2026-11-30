import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import {
  hasAllCounts,
  PROJECT_DELETION_COUNT_KEYS,
  PROJECT_DELETION_DETACHMENT_KEYS,
} from "@/definition/AgentProjectDeletion";

import {
  projectDeletionResult,
  readStoredProjectDeletion,
} from "./AgentProjectDeletionResult";

import type * as Deletion from "@/definition/AgentProjectDeletion";
import type { ProjectDeletionOutcome } from "@/backend/service/project/ProjectDeletionService";

vi.mock("@/definition/AgentProjectDeletion", async (importOriginal) => {
  const original = await importOriginal<typeof Deletion>();
  return { ...original, hasAllCounts: vi.fn(original.hasAllCounts) };
});

function counts(keys: readonly string[]): Record<string, number> {
  return Object.fromEntries(keys.map((key) => [key, 1]));
}

function storedScope(): Record<string, unknown> {
  return {
    project: {
      id: "project",
      name: "Name",
      status: "active",
      isArchived: false,
      departmentNames: ["Department"],
    },
    counts: counts(PROJECT_DELETION_COUNT_KEYS),
    detached: counts(PROJECT_DELETION_DETACHMENT_KEYS),
  };
}

function stored(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: "project",
    targetType: "project",
    changed: true,
    affectedUserIds: ["u1", "u2"],
    deleted: storedScope(),
    ...overrides,
  });
}

describe("projectDeletionResult", () => {
  it("describes the completed deletion", () => {
    const scope = storedScope();
    const outcome = {
      scope,
      memberIds: ["u1"],
    } as unknown as ProjectDeletionOutcome;
    expect(projectDeletionResult(outcome)).toEqual({
      id: "project",
      targetType: "project",
      changed: true,
      affectedUserIds: ["u1"],
      deleted: scope,
    });
  });
});

describe("readStoredProjectDeletion", () => {
  it("reads a stored result back", () => {
    const result = readStoredProjectDeletion(stored());
    expect(result.id).toBe("project");
    expect(result.affectedUserIds).toEqual(["u1", "u2"]);
    expect(result.deleted).toEqual(storedScope());
  });

  it.each([
    ["wrong target type", { targetType: "task" }],
    ["unchanged", { changed: false }],
    ["no user list", { affectedUserIds: "u1" }],
    ["bad id", { id: "" }],
    ["bad scope", { deleted: [] }],
  ])("refuses a result with %s", (label, overrides) => {
    expect(() => readStoredProjectDeletion(stored(overrides))).toThrow(
      AgentOperationError,
    );
  });

  it("refuses a result that is not an object", () => {
    expect(() => readStoredProjectDeletion("[]")).toThrow(AgentOperationError);
  });

  it.each([
    [
      "a missing count",
      (scope: Record<string, unknown>) => ({ ...scope, counts: {} }),
    ],
    [
      "a negative count",
      (scope: Record<string, unknown>) => ({
        ...scope,
        detached: {
          ...counts(PROJECT_DELETION_DETACHMENT_KEYS),
          wikiLinks: -1,
        },
      }),
    ],
    [
      "a fractional count",
      (scope: Record<string, unknown>) => ({
        ...scope,
        detached: {
          ...counts(PROJECT_DELETION_DETACHMENT_KEYS),
          wikiLinks: 1.5,
        },
      }),
    ],
    [
      "a text name",
      (scope: Record<string, unknown>) => ({
        ...scope,
        project: { ...(scope.project as object), name: 3 },
      }),
    ],
    [
      "a text status",
      (scope: Record<string, unknown>) => ({
        ...scope,
        project: { ...(scope.project as object), status: 3 },
      }),
    ],
    [
      "a non-boolean archive flag",
      (scope: Record<string, unknown>) => ({
        ...scope,
        project: { ...(scope.project as object), isArchived: "no" },
      }),
    ],
    [
      "non-list departments",
      (scope: Record<string, unknown>) => ({
        ...scope,
        project: { ...(scope.project as object), departmentNames: "x" },
      }),
    ],
    [
      "non-text departments",
      (scope: Record<string, unknown>) => ({
        ...scope,
        project: { ...(scope.project as object), departmentNames: [1] },
      }),
    ],
  ])("refuses a scope with %s", (label, change) => {
    const json = stored({ deleted: change(storedScope()) });
    expect(() => readStoredProjectDeletion(json)).toThrow(AgentOperationError);
  });

  it("refuses counts that fail the completeness check", () => {
    vi.mocked(hasAllCounts).mockReturnValueOnce(false);
    expect(() => readStoredProjectDeletion(stored())).toThrow(
      AgentOperationError,
    );
  });
});
