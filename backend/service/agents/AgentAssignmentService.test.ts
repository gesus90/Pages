import { describe, expect, it, vi } from "vitest";

import { AgentAssignmentRepository } from "@/backend/database/repositories/agent/AgentAssignmentRepository";
import { AgentCatalogRepository } from "@/backend/database/repositories/agent/AgentCatalogRepository";
import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AgentError } from "@/backend/error/AgentErrors";

import { AgentAssignmentService } from "./AgentAssignmentService";

import type { AgentAssignment } from "@/definition/AgentAssignment";
import type { AccountAccess } from "@/definition/Authorization";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function fakeOf<T extends object>(
  type: { readonly prototype: T },
  members: Partial<T>,
): T {
  return Object.assign(Object.create(type.prototype), members);
}

const administrator: AccountAccess = {
  userId: "admin",
  role: null,
  isAdmin: true,
  mode: "admin",
  firstName: "A",
  lastName: "B",
  isActive: true,
  departments: [],
  managedDepartments: [],
  allDepartments: true,
  allProjects: true,
  hasHadDepartment: false,
};

const assignment: AgentAssignment = {
  function: "skills",
  connectionId: "c1",
  model: "m1",
  reasoningEffort: null,
};

function fixture(
  connectionFind: () => Promise<null>,
  remove = vi.fn(async () => {}),
): AgentAssignmentService {
  return new AgentAssignmentService({
    assignments: fakeOf(AgentAssignmentRepository, {
      list: async () => [assignment],
      remove,
    }),
    connections: fakeOf(AgentConnectionRepository, { find: connectionFind }),
  });
}

describe("list", () => {
  it("reports the reason an assignment cannot run", async () => {
    const service = fixture(async () => null);
    await expect(service.list(administrator)).resolves.toEqual([
      { ...assignment, error: "connectionUnavailable" },
    ]);
  });

  it("rethrows an unexpected failure", async () => {
    const failure = new Error("database");
    const service = fixture(async () => {
      throw failure;
    });
    await expect(service.list(administrator)).rejects.toBe(failure);
  });

  it("lists a resolvable assignment without an error", async () => {
    const service = new AgentAssignmentService({
      assignments: fakeOf(AgentAssignmentRepository, {
        list: async () => [assignment],
      }),
      connections: fakeOf(AgentConnectionRepository, {
        find: async () => ({
          isActive: true,
          id: "c1",
          name: "C",
          provider: "claude_code",
          hasApiKey: false,
          testModel: null,
          reasoningEffort: null,
          cliLoggedInAt: "2026-01-01",
          cliAccountLabel: null,
          updatedAt: "2026-01-01",
        }),
        catalogs: () =>
          fakeOf(AgentCatalogRepository, {
            find: async () => ({
              intervalHours: 24,
              nextRefreshAt: null,
              attemptedAt: null,
              refreshedAt: null,
              errorCode: null,
              models: [
                {
                  id: "m1",
                  name: "M",
                  contextWindow: null,
                  promptPrice: null,
                  completionPrice: null,
                  isFree: false,
                  reasoning: "none" as const,
                  reasoningEfforts: [],
                  defaultReasoningEffort: null,
                },
              ],
            }),
          }),
      }),
    });
    await expect(service.list(administrator)).resolves.toMatchObject([
      { error: null },
    ]);
  });

  it("requires an administrator", async () => {
    const service = fixture(async () => null);
    await expect(
      service.list({ ...administrator, isAdmin: false, mode: "role" }),
    ).rejects.toThrow();
  });
});

describe("remove", () => {
  it("removes a known function", async () => {
    const remove = vi.fn(async () => {});
    await fixture(async () => null, remove).remove(administrator, "skills");
    expect(remove).toHaveBeenCalledWith("skills");
  });

  it("rejects an unknown function", async () => {
    const remove = vi.fn(async () => {});
    await expect(
      fixture(async () => null, remove).remove(administrator, "other"),
    ).rejects.toThrow(AgentError);
    expect(remove).not.toHaveBeenCalled();
  });
});
