import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AgentCatalogRepository } from "@/backend/database/repositories/agent/AgentCatalogRepository";
import { AgentProfileRepository } from "@/backend/database/repositories/agent/AgentProfileRepository";
import { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import { UserGroupRepository } from "@/backend/database/repositories/UserGroupRepository";
import { emptyAgentConfiguration } from "@/definition/AgentConfiguration";

import { AgentOperationRegistry } from "./AgentOperationRegistry";
import { resolveAgentAssignmentFor } from "./AgentAssignmentResolution";
import {
  requirePlanConsumerModel,
  requirePlanModelResources,
  resolvePlanModel,
} from "./AgentPlanModel";
import { AgentProfileService } from "./AgentProfileService";

import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { AgentPlanRunResources } from "@/backend/agents/AgentPlanRunResources";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentCatalogModel } from "@/definition/AgentModelCatalog";
import type { AgentPlanConfiguration } from "@/definition/AgentPlanConfiguration";
import type { AgentProfile } from "@/definition/AgentProfile";
import type { ResolvedAgentAssignment } from "./AgentAssignmentResolution";
import type { ProfileDependencies } from "./AgentProfileService";

vi.mock("./AgentAssignmentResolution", () => ({
  resolveAgentAssignmentFor: vi.fn(),
}));

const connection: AgentConnectionRecord = {
  isActive: true,
  id: "connection",
  name: "Connection",
  provider: "codex_cli",
  hasApiKey: false,
  testModel: null,
  reasoningEffort: null,
  cliLoggedInAt: null,
  cliAccountLabel: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const assignment: ResolvedAgentAssignment = {
  connection,
  model: "model",
  reasoningEffort: null,
};

const viewer: AgentViewer = {
  actor: {
    userId: "user",
    role: null,
    isAdmin: false,
    mode: "role",
    firstName: "First",
    lastName: "Last",
    isActive: true,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
  },
  groupIds: [],
};

const configuration: AgentPlanConfiguration = {
  name: "Model",
  revision: 1,
  modelProfileId: "profile",
  model: "model",
  provider: "codex_cli",
  reasoningEffort: null,
  template: { markdown: "", parameters: [], directoryParameter: null },
};

const profile: AgentProfile = {
  id: "profile",
  name: "Profile",
  connectionId: "connection",
  model: "model",
  reasoningEffort: null,
  isActive: true,
  purposes: ["agent"],
  targets: [{ kind: "system", targetId: "agent" }],
};

function blank<Instance extends object>(type: {
  readonly prototype: Instance;
  new (...parameters: never[]): Instance;
}): Instance {
  const instance: unknown = Object.create(type.prototype);
  if (!(instance instanceof type)) throw new Error("no instance");
  return instance;
}

function catalogModel(
  overrides: Partial<AgentCatalogModel> = {},
): AgentCatalogModel {
  return {
    id: "model",
    name: "Model",
    contextWindow: null,
    promptPrice: null,
    completionPrice: null,
    isFree: false,
    reasoning: "unknown",
    reasoningEfforts: [],
    defaultReasoningEffort: null,
    ...overrides,
  };
}

function connectionsWith(
  models: readonly AgentCatalogModel[],
): AgentConnectionRepository {
  const connections = blank(AgentConnectionRepository);
  const catalogs = blank(AgentCatalogRepository);
  vi.spyOn(catalogs, "find").mockResolvedValue({
    models,
    intervalHours: 0,
    nextRefreshAt: null,
    attemptedAt: null,
    refreshedAt: null,
    errorCode: null,
  });
  vi.spyOn(connections, "catalogs").mockReturnValue(catalogs);
  return connections;
}

function dependenciesWith(
  connections: AgentConnectionRepository,
): ProfileDependencies {
  return {
    profiles: blank(AgentProfileRepository),
    connections,
    authorization: blank(AuthorizationRepository),
    groups: blank(UserGroupRepository),
    operations: blank(AgentOperationRegistry),
  };
}

beforeEach(() => {
  vi.mocked(resolveAgentAssignmentFor).mockReset();
  vi.mocked(resolveAgentAssignmentFor).mockResolvedValue(assignment);
});

describe("resolvePlanModel", () => {
  function resolve(
    source: AgentProfile | null,
    overrides: Partial<AgentPlanConfiguration> = {},
    projectId: string | null = "project",
  ): ReturnType<typeof resolvePlanModel> {
    return resolvePlanModel(
      dependenciesWith(connectionsWith([catalogModel()])),
      viewer,
      { ...configuration, ...overrides },
      { profiles: source ? [source] : [], projectId },
    );
  }

  it("resolves the pinned model of a granted agent profile", async () => {
    expect(await resolve(profile)).toEqual({
      assignment,
      accessAgentId: "profile",
    });
    expect(resolveAgentAssignmentFor).toHaveBeenCalledWith(
      expect.any(AgentConnectionRepository),
      viewer,
      { connectionId: "connection", model: "model", reasoningEffort: null },
    );
  });

  it("accepts a profile of the same project", async () => {
    const scoped = {
      ...profile,
      configuration: {
        ...emptyAgentConfiguration("system"),
        projectId: "project",
      },
    };
    expect((await resolve(scoped)).accessAgentId).toBe("profile");
  });

  it("accepts a profile without a project restriction", async () => {
    const open = { ...profile, configuration: emptyAgentConfiguration() };
    expect((await resolve(open)).accessAgentId).toBe("profile");
  });

  it("refuses a node without a pinned model profile", async () => {
    await expect(
      resolve(profile, { modelProfileId: "" }),
    ).rejects.toMatchObject({ code: "model_assignment_missing" });
  });

  it.each([
    { name: "an unknown profile", source: null },
    { name: "a personal profile", source: { ...profile, ownerId: "user" } },
    { name: "an inactive profile", source: { ...profile, isActive: false } },
    {
      name: "a chat profile",
      source: { ...profile, purposes: ["chat" as const] },
    },
    { name: "an ungranted profile", source: { ...profile, targets: [] } },
    {
      name: "a profile of another project",
      source: {
        ...profile,
        configuration: {
          ...emptyAgentConfiguration("system"),
          projectId: "other",
        },
      },
    },
    {
      name: "a profile whose model changed",
      source: { ...profile, model: "other" },
    },
  ])("refuses $name", async ({ source }) => {
    await expect(resolve(source)).rejects.toMatchObject({
      code: "agent_usage_denied",
    });
  });

  it("refuses a model whose catalog the consumer cannot run", async () => {
    const refusing = dependenciesWith(
      connectionsWith([catalogModel({ isToolCapable: false })]),
    );
    await expect(
      resolvePlanModel(refusing, viewer, configuration, {
        profiles: [profile],
        projectId: "project",
      }),
    ).rejects.toMatchObject({ code: "provider_model_not_found" });
  });

  it("refuses a connection whose provider changed", async () => {
    await expect(
      resolve(profile, { provider: "opencode" }),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });
});

describe("requirePlanConsumerModel", () => {
  it("accepts a model the plan consumer can run", async () => {
    await requirePlanConsumerModel(
      connectionsWith([catalogModel()]),
      assignment,
    );
  });

  it("accepts a model the catalog does not list", async () => {
    await requirePlanConsumerModel(
      connectionsWith([catalogModel({ id: "other" })]),
      assignment,
    );
  });

  it("refuses a listed model without tool calls", async () => {
    await expect(
      requirePlanConsumerModel(
        connectionsWith([catalogModel({ isToolCapable: false })]),
        assignment,
      ),
    ).rejects.toMatchObject({ code: "provider_model_not_found" });
  });
});

describe("requirePlanModelResources", () => {
  const resources: AgentPlanRunResources = {
    projectId: "project",
    workspaceIds: [],
    taskIds: [],
    wikiIds: [],
    ticketIds: [],
    agentIds: ["visible"],
    connectionIds: ["connection"],
  };

  function profiles(isVisible: boolean): {
    service: AgentProfileService;
    requireConnection: ReturnType<typeof vi.fn>;
  } {
    const service = blank(AgentProfileService);
    const requireConnection = vi
      .spyOn(service, "requireConnection")
      .mockResolvedValue(undefined);
    vi.spyOn(service, "isVisible").mockResolvedValue(isVisible);
    return { service, requireConnection };
  }

  it("checks every connection and agent of the run", async () => {
    const { service, requireConnection } = profiles(true);
    await requirePlanModelResources(service, "user", resources);
    expect(requireConnection).toHaveBeenCalledWith("user", "connection");
  });

  it("works for a run without stored connections", async () => {
    const { service, requireConnection } = profiles(true);
    await requirePlanModelResources(service, "user", {
      ...resources,
      connectionIds: undefined,
    });
    expect(requireConnection).not.toHaveBeenCalled();
  });

  it("refuses an agent the person cannot see", async () => {
    const { service } = profiles(false);
    await expect(
      requirePlanModelResources(service, "user", resources),
    ).rejects.toMatchObject({ code: "plan_access_denied" });
  });
});
