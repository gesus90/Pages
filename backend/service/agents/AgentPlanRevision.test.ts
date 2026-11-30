import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanInput } from "@/backend/agents/AgentPlanInput";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";
import { planExecutionIssues } from "@/definition/AgentPlanGraph";
import {
  isPlanJumpOut,
  planCalledPlanIds,
  wouldCloseCallCycle,
} from "@/definition/AgentPlanJump";

import { requireManagementPlanAccess } from "../management/ManagementPlanAccess";
import { reviseAgentPlan } from "./AgentPlanRevision";

import type { AgentPlan } from "@/definition/AgentPlan";

vi.mock("@/backend/agents/AgentPlanInput", () => ({ readPlanInput: vi.fn() }));
vi.mock("@/backend/security/AgentTextSafety", () => ({
  requireCredentialFreeText: vi.fn(),
}));
vi.mock("@/definition/AgentPlanGraph", () => ({
  planExecutionIssues: vi.fn(),
}));
vi.mock("@/definition/AgentPlanGroupUpgrade", () => ({
  withPortlessPlanGroups: (plan: unknown) => plan,
}));
vi.mock("@/definition/AgentPlanJump", () => ({
  isPlanJumpOut: vi.fn(),
  planCalledPlanIds: vi.fn(),
  wouldCloseCallCycle: vi.fn(),
}));
vi.mock("../management/ManagementPlanAccess", () => ({
  requireManagementPlanAccess: vi.fn(),
}));
vi.mock("./AgentPlanOwnership", () => ({
  planOwnership: vi.fn().mockResolvedValue({ ownerId: "owner" }),
  requireOwnerForProjectChange: vi.fn(),
}));
vi.mock("./AgentPlanReferences", () => ({
  validatePlanReferences: vi.fn(),
}));

function loose(value: unknown): never {
  return value as never;
}

const proposedBase = { name: "Plan", nodes: [], revision: 3 };

type Stub = ReturnType<typeof vi.fn>;

interface Built {
  readonly dependencies: {
    readonly access: {
      readonly require: Stub;
      readonly team: Stub;
      readonly validateSharing: Stub;
    };
    readonly plans: { readonly list: Stub };
    readonly profiles: { readonly catalog: Stub };
    readonly preparation: { readonly prepare: Stub };
    readonly remoteTargets?: { readonly validate: Stub };
  };
  readonly context: {
    readonly userId: string;
    readonly id: string | null;
    readonly input: object;
    readonly pins: { readonly pin: Stub };
    readonly resolveWorkspace: Stub;
  };
}

function build(
  options: { isManagement?: boolean; calls?: object[] } = {},
): Built {
  const dependencies = {
    access: {
      require: vi.fn(),
      team: vi.fn().mockResolvedValue({ isManagement: options.isManagement }),
      validateSharing: vi.fn(),
    },
    plans: { list: vi.fn().mockResolvedValue(options.calls ?? []) },
    profiles: { catalog: vi.fn().mockResolvedValue("catalog") },
    preparation: { prepare: vi.fn() },
    remoteTargets: { validate: vi.fn() },
  };
  const context = {
    userId: "u",
    id: null,
    input: {},
    pins: { pin: vi.fn(async (user: string, plan: object) => plan) },
    resolveWorkspace: vi.fn().mockResolvedValue({ projectId: "p1" }),
  };
  return { dependencies, context };
}

function revise(built: Built, id: string | null = null): Promise<AgentPlan> {
  return reviseAgentPlan(
    built.dependencies as never,
    loose({
      ...built.context,
      id,
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readPlanInput).mockReturnValue(loose({ ...proposedBase }));
  vi.mocked(planCalledPlanIds).mockReturnValue([]);
  vi.mocked(planExecutionIssues).mockReturnValue([]);
});
describe("reviseAgentPlan (1)", () => {
  it("creates a new plan without groups", async () => {
    const built = build();
    const plan = await revise(built);
    expect(plan).toMatchObject({
      ownerId: "owner",
      projectId: "p1",
      revision: 3,
    });
    expect(plan.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(built.dependencies.access.require).not.toHaveBeenCalled();
    expect(built.dependencies.profiles.catalog).not.toHaveBeenCalled();
    expect(requireManagementPlanAccess).toHaveBeenCalledWith(
      false,
      expect.anything(),
      null,
    );
  });

  it("defaults the revision of a new plan to one", async () => {
    vi.mocked(readPlanInput).mockReturnValue(loose({ nodes: [] }));
    expect((await revise(build())).revision).toBe(1);
  });

  it("refuses a stored plan that cannot be edited or has changed", async () => {
    const readOnly = build();
    readOnly.dependencies.access.require.mockResolvedValue({
      canEdit: false,
      revision: 3,
    });
    await expect(revise(readOnly, "id")).rejects.toMatchObject({
      code: "plan_access_denied",
    });
    const stale = build();
    stale.dependencies.access.require.mockResolvedValue({
      canEdit: true,
      revision: 4,
    });
    await expect(revise(stale, "id")).rejects.toMatchObject({
      code: "plan_conflict",
    });
  });

  it("keeps the stored id and applies the resolved execution target", async () => {
    const built = build();
    built.dependencies.access.require.mockResolvedValue({
      canEdit: true,
      revision: 3,
      nodes: [],
    });
    built.context.resolveWorkspace.mockResolvedValue({
      projectId: "p1",
      executionTarget: { kind: "remote" },
    });
    const plan = await revise(built, "stored");
    expect(plan.id).toBe("stored");
    expect(plan.executionTarget).toEqual({ kind: "remote" });
  });

  it("refuses a project that differs from the workspace's", async () => {
    vi.mocked(readPlanInput).mockReturnValue(
      loose({
        ...proposedBase,
        projectId: "other",
      }),
    );
    await expect(revise(build())).rejects.toMatchObject({
      code: "plan_context_changed",
    });
    vi.mocked(readPlanInput).mockReturnValue(
      loose({
        ...proposedBase,
        projectId: "p1",
      }),
    );
    await expect(revise(build())).resolves.toBeDefined();
  });
});

describe("reviseAgentPlan (2)", () => {
  it("refuses a new git closeout node but keeps a saved one", async () => {
    vi.mocked(readPlanInput).mockReturnValue(
      loose({
        ...proposedBase,
        nodes: [
          { id: "g", type: "git_closeout" },
          { id: "a", type: "agent" },
        ],
      }),
    );
    await expect(revise(build())).rejects.toBeInstanceOf(
      AgentPlanValidationError,
    );
    const built = build();
    built.dependencies.access.require.mockResolvedValue({
      canEdit: true,
      revision: 3,
      nodes: [{ id: "g", type: "git_closeout" }],
    });
    await expect(revise(built, "stored")).resolves.toBeDefined();
  });

  it("prepares executable groups of a non-management plan", async () => {
    vi.mocked(readPlanInput).mockReturnValue(
      loose({
        ...proposedBase,
        nodes: [{ id: "g", type: "group" }],
      }),
    );
    const ready = build();
    await revise(ready);
    expect(ready.dependencies.preparation.prepare).toHaveBeenCalledTimes(1);

    vi.mocked(planExecutionIssues).mockReturnValue([{}] as never);
    const broken = build();
    await revise(broken);
    expect(broken.dependencies.preparation.prepare).not.toHaveBeenCalled();

    const management = build({ isManagement: true });
    await revise(management);
    expect(management.dependencies.profiles.catalog).not.toHaveBeenCalled();
  });

  it("works without remote target validation", async () => {
    const built = build();
    Reflect.deleteProperty(built.dependencies, "remoteTargets");
    await expect(revise(built)).resolves.toBeDefined();
  });
});

describe("reviseAgentPlan call cycles", () => {
  const jump = { id: "j", type: "jump", target: { planId: "other" } };

  beforeEach(() => {
    vi.mocked(readPlanInput).mockReturnValue(
      loose({
        ...proposedBase,
        nodes: [jump, { id: "n", type: "jump", target: null }],
      }),
    );
    vi.mocked(planCalledPlanIds).mockImplementation(
      (plan) => (plan as { called?: string[] }).called ?? ["other"],
    );
    vi.mocked(isPlanJumpOut).mockReturnValue(true);
  });

  it("refuses a jump that closes a cycle", async () => {
    vi.mocked(wouldCloseCallCycle).mockReturnValue(true);
    await expect(
      revise(build({ calls: [{ id: "x", called: ["y"] }] })),
    ).rejects.toBeInstanceOf(AgentPlanValidationError);
  });

  it("accepts jumps that close no cycle", async () => {
    vi.mocked(wouldCloseCallCycle).mockReturnValue(false);
    await expect(revise(build())).resolves.toBeDefined();
  });
});
