import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanWorkspaceConflictError } from "@/backend/error/AgentPlanWorkspaceConflictError";

import { validatePlanWorkingCopies } from "./AgentPlanWorkingCopies";

import type { AgentPlan } from "@/definition/AgentPlan";
import type { AgentPlanScriptSnapshot } from "./AgentPlanScriptPreparation";
import type { AgentPlanStepSnapshot } from "./AgentPlanSnapshot";

const arePlanNodesOrdered = vi.hoisted(() => vi.fn());
const overlapsWorkspacePath = vi.hoisted(() => vi.fn());

vi.mock("./AgentPlanGraph", () => ({ arePlanNodesOrdered }));
vi.mock("./AgentWorkspacePath", () => ({ overlapsWorkspacePath }));
vi.mock("./AgentPlanSnapshot", () => ({
  planStepDirectory: (step: { directory: unknown }) => step.directory,
}));
vi.mock("./AgentPlanWorkspaceConflict", () => ({
  workspaceConflict: (kind: string, entries: unknown[]) => ({ kind, entries }),
  localWorkspaceEntry: (workspace: object, id: string, name: string) => ({
    workspace,
    id,
    name,
  }),
}));
vi.mock("@/definition/AgentConfiguration", () => ({
  isAcpProvider: (provider: string) => provider === "acp",
  agentRunOptionsFor: (...args: [string, { access: string }]) => args[1],
}));

const plan = { edges: [] } as unknown as AgentPlan;

function workspaceOf(id: string, identity = id, path = `/${id}`): object {
  return { id, directoryIdentity: identity, path };
}

function agentOf(
  id: string,
  directory: object | null,
  extra: { access?: string; groupId?: string; provider?: string } = {},
): AgentPlanStepSnapshot {
  return {
    step: { id },
    name: `name-${id}`,
    provider: extra.provider ?? "acp",
    groupId: extra.groupId,
    template: { run: { access: extra.access ?? "write" } },
    directory,
  } as unknown as AgentPlanStepSnapshot;
}

function scriptOf(
  id: string,
  workspace: object | null,
): AgentPlanScriptSnapshot {
  return {
    step: { id, name: `script-${id}` },
    workspace,
  } as unknown as AgentPlanScriptSnapshot;
}

beforeEach(() => {
  arePlanNodesOrdered.mockReset().mockReturnValue(false);
  overlapsWorkspacePath.mockReset().mockReturnValue(false);
});

describe("validatePlanWorkingCopies", () => {
  it("accepts a plan without writers", () => {
    expect(() => validatePlanWorkingCopies(plan, [], [])).not.toThrow();
  });

  it("rejects two unordered agents in the same working copy", () => {
    const shared = workspaceOf("w");
    const steps = [agentOf("a", shared), agentOf("b", shared)];
    expect(() => validatePlanWorkingCopies(plan, steps, [])).toThrow(
      AgentPlanWorkspaceConflictError,
    );
  });

  it("accepts ordered agents", () => {
    arePlanNodesOrdered.mockReturnValue(true);
    const shared = workspaceOf("w");
    const steps = [agentOf("a", shared), agentOf("b", shared)];
    expect(() => validatePlanWorkingCopies(plan, steps, [])).not.toThrow();
  });

  it("skips groupmates, readers, missing directories and other directories", () => {
    const shared = workspaceOf("w");
    const sameGroup = [
      agentOf("a", shared, { groupId: "g" }),
      agentOf("b", shared, { groupId: "g" }),
    ];
    const readers = [
      agentOf("a", shared, { access: "read_only" }),
      agentOf("b", shared, { access: "read_only" }),
    ];
    const noFirst = [agentOf("a", null), agentOf("b", shared)];
    const noSecond = [agentOf("a", shared), agentOf("b", null)];
    const other = [
      agentOf("a", workspaceOf("x")),
      agentOf("b", workspaceOf("y")),
    ];
    const withScript = [agentOf("a", shared, { provider: "cli" })];
    for (const steps of [
      sameGroup,
      readers,
      noFirst,
      noSecond,
      other,
      withScript,
    ])
      expect(() => validatePlanWorkingCopies(plan, steps, [])).not.toThrow();
  });

  it("treats a writer next to a reader as a conflict and groups of different ids", () => {
    const shared = workspaceOf("w");
    const mixed = [
      agentOf("a", shared, { access: "read_only" }),
      agentOf("b", shared),
    ];
    expect(() => validatePlanWorkingCopies(plan, mixed, [])).toThrow();
    const groups = [
      agentOf("a", shared, { groupId: "g1" }),
      agentOf("b", shared, { groupId: "g2" }),
    ];
    expect(() => validatePlanWorkingCopies(plan, groups, [])).toThrow();
  });
});

describe("validatePlanWorkingCopies identity and scripts", () => {
  it("matches the working copy by identity and by overlapping path", () => {
    const byIdentity = [
      agentOf("a", workspaceOf("x", "same")),
      agentOf("b", workspaceOf("y", "same")),
    ];
    expect(() => validatePlanWorkingCopies(plan, byIdentity, [])).toThrow();
    overlapsWorkspacePath.mockReturnValue(true);
    const byPath = [
      agentOf("a", workspaceOf("x")),
      agentOf("b", workspaceOf("y")),
    ];
    expect(() => validatePlanWorkingCopies(plan, byPath, [])).toThrow();
  });

  it("rejects an unordered script next to an agent or script", () => {
    const shared = workspaceOf("w");
    expect(() =>
      validatePlanWorkingCopies(
        plan,
        [agentOf("a", shared)],
        [scriptOf("s", shared)],
      ),
    ).toThrow(AgentPlanWorkspaceConflictError);
    expect(() =>
      validatePlanWorkingCopies(
        plan,
        [],
        [scriptOf("s", shared), scriptOf("t", shared)],
      ),
    ).toThrow(AgentPlanWorkspaceConflictError);
  });

  it("accepts ordered scripts and scripts without a shared working copy", () => {
    const shared = workspaceOf("w");
    arePlanNodesOrdered.mockReturnValue(true);
    expect(() =>
      validatePlanWorkingCopies(
        plan,
        [agentOf("a", shared)],
        [scriptOf("s", shared)],
      ),
    ).not.toThrow();
    arePlanNodesOrdered.mockReturnValue(false);
    expect(() =>
      validatePlanWorkingCopies(
        plan,
        [
          agentOf("a", null),
          agentOf("c", workspaceOf("z"), { provider: "cli" }),
        ],
        [scriptOf("s", shared), scriptOf("t", null)],
      ),
    ).not.toThrow();
  });
});
