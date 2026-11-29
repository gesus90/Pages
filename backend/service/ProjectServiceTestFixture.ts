import { vi } from "vitest";

import type { Mock } from "vitest";

import { ProjectService } from "./ProjectService";

import type { ServerCache } from "@/backend/cache/ServerCache";
import type { PermissionService } from "@/backend/auth/PermissionService";
import type { ProjectRepository } from "@/backend/database/repositories/ProjectRepository";
import type { User } from "@/definition/User";

/** Builds a function double for every method name. */
export function doubleOf(names: readonly string[]): Record<string, Mock> {
  return Object.fromEntries(names.map((name) => [name, vi.fn()]));
}

export const ACTOR = { id: "actor-1" } as unknown as User;

/** Doubles around a project service. */
export interface ProjectServiceFixture {
  readonly permissions: Record<string, Mock>;
  readonly repository: Record<string, Mock> & {
    readonly authorization: Mock;
  };
  readonly service: ProjectService;
}

/** Creates repository and permission doubles around a project service. */
export function createProjectServiceFixture(
  tokenKey: Buffer | null = null,
  cache?: ServerCache,
): ProjectServiceFixture {
  const repository = {
    ...doubleOf([
      "addMember",
      "archiveEvent",
      "deleteIntegration",
      "findActivity",
      "findEvents",
      "findIconByProjectId",
      "findIntegration",
      "findIntegrationsByProjectIds",
      "findMembers",
      "findTags",
      "insertActivity",
      "insertEvent",
      "removeMember",
      "setIntegrationSyncEnabled",
      "setTags",
      "updateEvent",
      "updateMemberRole",
      "upsertIntegration",
    ]),
    authorization: vi.fn(() => ({
      snapshot: vi.fn().mockResolvedValue({
        accounts: [{ userId: "target-1" }],
      }),
    })),
  };
  const permissions = {
    hasCapability: vi.fn().mockResolvedValue(true),
    isManagement: vi.fn().mockResolvedValue(false),
  };
  const service = new ProjectService(
    repository as unknown as ProjectRepository,
    permissions as unknown as PermissionService,
    tokenKey,
    cache,
  );

  return { permissions, repository, service };
}
