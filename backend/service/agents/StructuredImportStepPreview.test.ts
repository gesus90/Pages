import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  compareDependencyTarget,
  compareMilestoneTarget,
  compareTicketTarget,
} from "./StructuredImportDecision";
import {
  emptyContribution,
  firstIssueByKey,
  previewSteps,
} from "./StructuredImportStepPreview";

import type { StoredAgentImportSource } from "@/backend/database/repositories/agents/AgentImportRepository";
import type { AgentStructuredIssue } from "@/definition/AgentStructuredImportManifest";
import type { StructuredImportEnvironment } from "./StructuredImportEnvironment";
import type {
  StructuredImportGraph,
  StructuredStep,
} from "./StructuredImportPlanner";

vi.mock("./StructuredImportDecision", () => ({
  structuredStepHash: vi.fn(() => "hash"),
  compareTicketTarget: vi.fn(),
  compareMilestoneTarget: vi.fn(),
  compareDependencyTarget: vi.fn(),
}));

const milestone: StructuredStep = {
  kind: "milestone",
  key: "milestone:m",
  name: "m",
  project: "p",
  label: "M",
};
const parentTicket: StructuredStep = {
  kind: "ticket",
  key: "ticket:t1",
  name: "t1",
  project: "p",
  label: "T1",
};
const childTicket: StructuredStep = {
  kind: "ticket",
  key: "ticket:t2",
  name: "t2",
  project: "p",
  label: "T2",
};
const dependency: StructuredStep = {
  kind: "dependency",
  key: "dependency:m>m",
  name: "m>m",
  project: "p",
  label: "D",
  from: "m",
  to: "m",
  linkType: "blocks",
};

function graphOf(steps: readonly StructuredStep[]): StructuredImportGraph {
  const sources: unknown = {};
  return {
    sources: sources as StructuredImportGraph["sources"],
    errors: [],
    edges: [],
    steps,
    parents: new Map([["t2", "t1"]]),
    milestones: new Map([["t2", "m"]]),
  };
}

function mappingOf(targetId = "target"): StoredAgentImportSource {
  const mapping: unknown = { targetId };
  return mapping as StoredAgentImportSource;
}

function environmentOf(
  findSource: (projectId: string, key: string) => unknown,
): StructuredImportEnvironment {
  return {
    imports: {
      findSource: vi.fn(async (...args: [string, string]) =>
        findSource(...args),
      ),
    },
  } as unknown as StructuredImportEnvironment;
}

const projectIds = new Map([["p", "pid"]]);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("helpers", () => {
  it("builds an empty contribution", () => {
    expect(emptyContribution()).toEqual({
      objects: [],
      edges: [],
      errors: [],
      conflicts: [],
    });
  });

  it("keeps the first issue of each key", () => {
    const first: AgentStructuredIssue = {
      code: "INVALID_REQUEST",
      reason: "cycle",
      keys: ["a", "b"],
    };
    const second: AgentStructuredIssue = { ...first, keys: ["b", "c"] };
    const keys = firstIssueByKey([first, second]);
    expect(keys.get("b")).toBe(first);
    expect(keys.get("c")).toBe(second);
  });
});

describe("previewSteps", () => {
  it("flags invalid steps and steps of unknown projects", async () => {
    const result = await previewSteps(
      environmentOf(() => null),
      {
        graph: graphOf([milestone, parentTicket]),
        projectIds: new Map([["other", "x"]]),
        errors: [
          { code: "INVALID_REQUEST", reason: "cycle", keys: ["milestone:m"] },
        ],
      },
    );
    expect(result.objects.map((o) => [o.action, o.reason])).toEqual([
      ["invalid", "cycle"],
      ["invalid", null],
    ]);
  });

  it("blocks creations that build on an object that is not usable", async () => {
    vi.mocked(compareMilestoneTarget).mockResolvedValue({
      action: "conflict",
      reason: "target_removed",
      shouldRefresh: false,
    });
    const result = await previewSteps(
      environmentOf((_, key) => (key === "milestone:m" ? mappingOf() : null)),
      {
        graph: graphOf([milestone, parentTicket, childTicket, dependency]),
        projectIds,
        errors: [],
      },
    );
    expect(result.objects.map((o) => o.action)).toEqual([
      "conflict",
      "create",
      "blocked",
      "blocked",
    ]);
    expect(result.objects[0]?.targetId).toBeNull();
    expect(result.objects[2]?.reason).toBe("blocked");
    expect(result.conflicts).toEqual([
      { code: "CONFLICT", reason: "target_removed", keys: ["milestone:m"] },
    ]);
  });
});

describe("previewSteps with mapped sources", () => {
  it("compares mapped sources of every kind", async () => {
    vi.mocked(compareMilestoneTarget).mockResolvedValue({
      action: "unchanged",
      reason: null,
      shouldRefresh: false,
    });
    const conflict: unknown = {
      action: "conflict",
      reason: null,
      shouldRefresh: false,
    };
    vi.mocked(compareTicketTarget).mockResolvedValue(conflict as never);
    vi.mocked(compareDependencyTarget).mockResolvedValue({
      action: "unchanged",
      reason: null,
      shouldRefresh: false,
    });
    const result = await previewSteps(
      environmentOf(() => mappingOf()),
      {
        graph: graphOf([milestone, parentTicket, childTicket, dependency]),
        projectIds,
        errors: [],
      },
    );
    expect(result.objects.map((o) => o.action)).toEqual([
      "unchanged",
      "conflict",
      "conflict",
      "unchanged",
    ]);
    expect(result.objects[1]?.targetId).toBe("target");
    expect(result.conflicts[0]?.reason).toBe("source_changed");
    expect(vi.mocked(compareTicketTarget).mock.calls[1]?.[2].resolved).toEqual({
      parentId: "target",
      milestoneId: "target",
    });
    expect(vi.mocked(compareTicketTarget).mock.calls[0]?.[2].resolved).toEqual({
      parentId: null,
      milestoneId: null,
    });
  });

  it("creates objects whose dependencies are usable", async () => {
    const result = await previewSteps(
      environmentOf(() => null),
      {
        graph: graphOf([milestone, parentTicket, childTicket, dependency]),
        projectIds,
        errors: [],
      },
    );
    expect(result.objects.map((o) => o.action)).toEqual([
      "create",
      "create",
      "create",
      "create",
    ]);
  });
});

describe("previewSteps with conflicting sources", () => {
  it("builds on a conflicting object that still has a target", async () => {
    vi.mocked(compareMilestoneTarget).mockResolvedValue({
      action: "conflict",
      reason: "source_changed",
      shouldRefresh: false,
    });
    const result = await previewSteps(
      environmentOf((_, key) => (key === "milestone:m" ? mappingOf() : null)),
      {
        graph: graphOf([milestone, parentTicket, childTicket]),
        projectIds,
        errors: [],
      },
    );
    expect(result.objects.map((o) => o.action)).toEqual([
      "conflict",
      "create",
      "create",
    ]);
  });

  it("blocks a creation whose dependency is not planned yet", async () => {
    const result = await previewSteps(
      environmentOf(() => null),
      {
        graph: graphOf([childTicket]),
        projectIds,
        errors: [],
      },
    );
    expect(result.objects[0]?.action).toBe("blocked");
  });

  it("resolves no target for a mapped source whose links are not planned", async () => {
    vi.mocked(compareTicketTarget).mockResolvedValue({
      action: "unchanged",
      reason: null,
      shouldRefresh: false,
    });
    await previewSteps(
      environmentOf(() => mappingOf()),
      { graph: graphOf([childTicket]), projectIds, errors: [] },
    );
    expect(vi.mocked(compareTicketTarget).mock.calls[0]?.[2].resolved).toEqual({
      parentId: null,
      milestoneId: null,
    });
  });
});
