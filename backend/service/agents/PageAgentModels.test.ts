import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { emptyAgentConfiguration } from "@/definition/AgentConfiguration";

import { resolveAgentAssignmentFor } from "./AgentAssignmentResolution";
import {
  defaultPageAgentModel,
  defaultReasoningEffort,
  pageAgentModels,
  resolvePageAgentModel,
} from "./PageAgentModels";

import type { AgentViewer } from "@/backend/auth/AgentProfilePolicy";
import type { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import type { AgentCatalogRepository } from "@/backend/database/repositories/agent/AgentCatalogRepository";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AccountAccess } from "@/definition/Authorization";
import type { AgentCatalogModel } from "@/definition/AgentModelCatalog";
import type { AgentProfile } from "@/definition/AgentProfile";
import type { PageAgentModel } from "@/definition/PageAgent";
import type { ResolvedAgentAssignment } from "./AgentAssignmentResolution";
import type { ProfileDependencies } from "./AgentProfileService";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentAssignmentResolution", () => ({
  resolveAgentAssignmentFor: vi.fn(),
}));

/** A stand-in that carries only the members a test reads. */
function partial<T extends object>(members: Partial<T>): T {
  return Object.assign(Object.create(null), members);
}

const VIEWER = partial<AgentViewer>({
  actor: partial<AccountAccess>({
    userId: "u",
    departments: [],
    managedDepartments: [],
    role: null,
  }),
  groupIds: [],
});

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "p",
    name: "Model",
    connectionId: "c",
    model: "m",
    reasoningEffort: "low",
    isActive: true,
    purposes: ["agent"],
    targets: [{ kind: "system", targetId: "agent" }],
    ...overrides,
  };
}

function listed(overrides: Partial<AgentCatalogModel> = {}): AgentCatalogModel {
  return {
    id: "m",
    name: "M",
    contextWindow: null,
    promptPrice: null,
    completionPrice: null,
    isFree: false,
    reasoning: "levels",
    reasoningEfforts: ["low"],
    defaultReasoningEffort: "low",
    ...overrides,
  };
}

function dependencies(
  models: readonly AgentCatalogModel[],
): ProfileDependencies {
  return partial<ProfileDependencies>({
    connections: partial<AgentConnectionRepository>({
      catalogs: () =>
        partial<AgentCatalogRepository>({
          find: async () => ({
            models,
            intervalHours: 24,
            nextRefreshAt: null,
            attemptedAt: null,
            refreshedAt: null,
            errorCode: null,
          }),
        }),
    }),
  });
}

const assignmentMock = vi.mocked(resolveAgentAssignmentFor);

beforeEach(() => {
  assignmentMock.mockReset();
  assignmentMock.mockResolvedValue(
    partial<ResolvedAgentAssignment>({
      connection: partial<AgentConnectionRecord>({ provider: "codex_cli" }),
    }),
  );
});

describe("resolvePageAgentModel", () => {
  const agent = profile({ id: "agent", modelProfileId: "p" });

  it("requires a model profile", async () => {
    await expect(
      resolvePageAgentModel(dependencies([]), VIEWER, profile(), []),
    ).rejects.toThrow(AgentError);
  });

  it.each([
    ["unknown source", []],
    ["foreign connection", [profile({ connectionId: "x" })]],
    ["other model", [profile({ model: "x" })]],
  ])("denies %s", async (label, profiles) => {
    await expect(
      resolvePageAgentModel(dependencies([]), VIEWER, agent, profiles),
    ).rejects.toThrow(AgentError);
  });

  it("resolves a released model", async () => {
    const result = await resolvePageAgentModel(
      dependencies([]),
      VIEWER,
      agent,
      [profile()],
    );
    expect(result.sourceId).toBe("p");
  });
});

describe("defaults", () => {
  it("picks the first model", () => {
    expect(defaultPageAgentModel([])).toBeNull();
    const model = partial<PageAgentModel>({ id: "a" });
    expect(defaultPageAgentModel([model])).toBe(model);
  });

  it("chooses a reasoning effort", () => {
    expect(
      defaultReasoningEffort({
        reasoningEfforts: ["medium", "low"],
        catalogDefaultReasoningEffort: "low",
      }),
    ).toBe("medium");
    expect(
      defaultReasoningEffort({
        reasoningEfforts: ["low"],
        catalogDefaultReasoningEffort: "low",
      }),
    ).toBe("low");
    expect(
      defaultReasoningEffort({
        reasoningEfforts: ["low"],
        catalogDefaultReasoningEffort: "high",
      }),
    ).toBeNull();
    expect(
      defaultReasoningEffort({
        reasoningEfforts: ["low"],
        catalogDefaultReasoningEffort: null,
      }),
    ).toBeNull();
  });
});

describe("pageAgentModels", () => {
  it("skips profiles that are not model sources", async () => {
    const skipped = [
      profile({ ownerId: "o" }),
      profile({ isActive: false }),
      profile({ purposes: ["chat"] }),
      profile({
        configuration: { ...emptyAgentConfiguration(), projectId: "other" },
      }),
      profile({ targets: [] }),
    ];
    expect(await pageAgentModels(dependencies([]), VIEWER, skipped)).toEqual(
      [],
    );
  });

  it("lists a model with catalog facts", async () => {
    const models = await pageAgentModels(
      dependencies([
        listed({ promptPrice: "0", completionPrice: "0", isFree: true }),
      ]),
      VIEWER,
      [
        profile({
          configuration: { ...emptyAgentConfiguration(), projectId: "pr" },
        }),
      ],
      "pr",
    );
    expect(models).toEqual([
      {
        id: "p",
        name: "Model",
        model: "m",
        reasoning: "levels",
        reasoningEfforts: ["low"],
        catalogDefaultReasoningEffort: "low",
        reasoningEffort: "low",
        provider: "codex_cli",
        isFree: true,
      },
    ]);
  });

  it("marks models that cannot chat and omits unstated prices", async () => {
    const [model] = await pageAgentModels(
      dependencies([listed({ isToolCapable: false })]),
      VIEWER,
      [profile()],
    );
    expect(model.isChatCapable).toBe(false);
    expect(model.isFree).toBeUndefined();
  });

  it("states a free mark when only one price is known", async () => {
    const [model] = await pageAgentModels(
      dependencies([listed({ promptPrice: "1" })]),
      VIEWER,
      [profile()],
    );
    expect(model.isFree).toBe(false);
  });

  it("falls back to unknown facts when the catalog lacks the model", async () => {
    const [model] = await pageAgentModels(dependencies([]), VIEWER, [
      profile(),
    ]);
    expect(model).toMatchObject({
      reasoning: "unknown",
      reasoningEfforts: [],
      catalogDefaultReasoningEffort: null,
    });
  });

  it("leaves out models whose assignment fails and rethrows others", async () => {
    assignmentMock.mockRejectedValueOnce(
      new AgentExecutionError("modelUnavailable"),
    );
    expect(
      await pageAgentModels(dependencies([]), VIEWER, [profile()]),
    ).toEqual([]);
    assignmentMock.mockRejectedValueOnce(new Error("boom"));
    await expect(
      pageAgentModels(dependencies([]), VIEWER, [profile()]),
    ).rejects.toThrow("boom");
  });
});
