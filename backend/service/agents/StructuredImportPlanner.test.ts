import { beforeEach, describe, expect, it, vi } from "vitest";

import { validateMilestoneInput } from "@/backend/service/MilestoneValidation";
import { validateWorkItemText } from "@/backend/service/task/WorkItemValidation";

import {
  dependencyKey,
  planStructuredImport,
  structuredKey,
} from "./StructuredImportPlanner";

import type * as MilestoneValidation from "@/backend/service/MilestoneValidation";
import type * as WorkItemValidation from "@/backend/service/task/WorkItemValidation";
import type {
  AgentStructuredLink,
  AgentStructuredManifest,
  AgentStructuredSource,
} from "@/definition/AgentStructuredImportManifest";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/MilestoneValidation", async (original) => {
  const actual = await original<typeof MilestoneValidation>();
  return { validateMilestoneInput: vi.fn(actual.validateMilestoneInput) };
});
vi.mock("@/backend/service/task/WorkItemValidation", async (original) => {
  const actual = await original<typeof WorkItemValidation>();
  return { validateWorkItemText: vi.fn(actual.validateWorkItemText) };
});

const PROJECT: AgentStructuredSource = {
  kind: "project",
  key: "p",
  projectId: "id",
};

function ticket(
  key: string,
  type: "initiative" | "epic" | "task" | "subtask" = "task",
  project = "p",
  title = key,
): AgentStructuredSource {
  return { kind: "ticket", key, project, type, title, description: "" };
}

function milestone(
  key: string,
  project = "p",
  name = key,
  dates: { startAt?: string; dueAt?: string } = {},
): AgentStructuredSource {
  return {
    kind: "milestone",
    key,
    project,
    name,
    description: "",
    startAt: dates.startAt ?? null,
    dueAt: dates.dueAt ?? null,
  };
}

function plan(
  sources: AgentStructuredSource[],
  links: AgentStructuredLink[] = [],
  wiki: AgentStructuredManifest["wiki"] = null,
): ReturnType<typeof planStructuredImport> {
  return planStructuredImport({
    version: "1",
    sources: [PROJECT, ...sources],
    links,
    assets: [],
    wiki,
  });
}

function reasons(graph: ReturnType<typeof planStructuredImport>): string[] {
  return graph.errors.map((error) => error.reason);
}

describe("keys", () => {
  it("builds plan keys", () => {
    expect(structuredKey("ticket", "a")).toBe("ticket:a");
    expect(dependencyKey("a", "b", "blocks")).toBe("dependency:a>b:blocks");
  });
});

describe("planStructuredImport sources", () => {
  it("reports invalid and duplicate keys and skips wiki sources", () => {
    const graph = planStructuredImport({
      version: "1",
      sources: [
        PROJECT,
        PROJECT,
        { ...PROJECT, key: "-x" },
        ticket("t"),
        ticket("t"),
        milestone("m"),
        milestone("m"),
        { kind: "wiki", key: "a.md", content: "" },
      ],
      links: [],
      assets: [],
      wiki: { project: "p", parentId: null },
    });
    expect(graph.errors).toEqual([
      { code: "INVALID_REQUEST", reason: "duplicate_key", keys: ["project:p"] },
      { code: "INVALID_REQUEST", reason: "invalid_key", keys: ["project:-x"] },
      { code: "INVALID_REQUEST", reason: "duplicate_key", keys: ["ticket:t"] },
      {
        code: "INVALID_REQUEST",
        reason: "duplicate_key",
        keys: ["milestone:m"],
      },
    ]);
  });

  it("requires a known project", () => {
    expect(
      reasons(plan([ticket("a", "task", ""), milestone("m", "zzz")])),
    ).toEqual(["project_required", "unknown_project"]);
  });
});

describe("planStructuredImport fields", () => {
  it("reports invalid ticket and milestone fields", () => {
    const graph = plan([
      ticket("a", "task", "p", " "),
      milestone("m", "p", " "),
    ]);
    expect(reasons(graph)).toEqual(["invalid_field", "invalid_field"]);
  });

  it("rethrows unexpected validator errors", () => {
    vi.mocked(validateWorkItemText).mockImplementationOnce(() => {
      throw new Error("boom");
    });
    expect(() => plan([ticket("a")])).toThrow("boom");
    vi.mocked(validateMilestoneInput).mockImplementationOnce(() => {
      throw new Error("boom");
    });
    expect(() => plan([milestone("m")])).toThrow("boom");
  });
});

describe("planStructuredImport links", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reports missing references and self references", () => {
    const graph = plan(
      [ticket("a"), milestone("m")],
      [
        { type: "parent", from: "a", to: "zzz" },
        { type: "parent", from: "a", to: "a" },
        { type: "dependency", from: "m", to: "m", linkType: "blocks" },
      ],
    );
    expect(reasons(graph)).toEqual([
      "missing_reference",
      "self_reference",
      "self_reference",
    ]);
  });

  it("reports project mismatches but not unresolved projects", () => {
    const graph = planStructuredImport({
      version: "1",
      sources: [
        PROJECT,
        { ...PROJECT, key: "q" },
        ticket("a", "task", "p"),
        ticket("b", "epic", "q"),
        ticket("c", "epic", ""),
      ],
      links: [
        { type: "parent", from: "a", to: "b" },
        { type: "parent", from: "a", to: "c" },
      ],
      assets: [],
      wiki: null,
    });
    expect(reasons(graph)).toEqual(["project_required", "project_mismatch"]);
  });

  it("collects parents, milestones and dependencies as edges", () => {
    const graph = plan(
      [
        ticket("e", "epic"),
        ticket("t"),
        milestone("m1"),
        milestone("m2"),
        milestone("m3"),
      ],
      [
        { type: "parent", from: "t", to: "e" },
        { type: "milestone", from: "t", to: "m1" },
        { type: "dependency", from: "m1", to: "m2", linkType: "blocks" },
      ],
    );
    expect(graph.errors).toEqual([]);
    expect(graph.parents.get("t")).toBe("e");
    expect(graph.milestones.get("t")).toBe("m1");
    expect(graph.edges).toHaveLength(3);
  });

  it("reports duplicate links", () => {
    const graph = plan(
      [ticket("e", "epic"), ticket("t"), milestone("m1"), milestone("m2")],
      [
        { type: "parent", from: "t", to: "e" },
        { type: "parent", from: "t", to: "e" },
        { type: "milestone", from: "t", to: "m1" },
        { type: "milestone", from: "t", to: "m2" },
        { type: "dependency", from: "m1", to: "m2", linkType: "blocks" },
        { type: "dependency", from: "m2", to: "m1", linkType: "follows" },
      ],
    );
    expect(reasons(graph)).toEqual([
      "duplicate_link",
      "duplicate_link",
      "duplicate_link",
    ]);
  });
});

describe("planStructuredImport hierarchy", () => {
  it("requires parents for subtasks and matching parent types", () => {
    const graph = plan(
      [
        ticket("s", "subtask"),
        ticket("i", "initiative"),
        ticket("t"),
        ticket("x", "initiative"),
      ],
      [{ type: "parent", from: "t", to: "i" }],
    );
    expect(graph.errors).toEqual([
      {
        code: "INVALID_REQUEST",
        reason: "parent_required",
        keys: ["ticket:s"],
      },
      {
        code: "INVALID_REQUEST",
        reason: "parent_type",
        keys: ["ticket:t", "ticket:i"],
      },
    ]);
  });

  it("reports cycles of the hierarchy and of every dependency type", () => {
    const graph = plan(
      [
        ticket("a", "task"),
        ticket("b", "task"),
        milestone("m1"),
        milestone("m2"),
        milestone("m3"),
      ],
      [
        { type: "parent", from: "a", to: "b" },
        { type: "parent", from: "b", to: "a" },
        { type: "dependency", from: "m1", to: "m2", linkType: "blocks" },
        { type: "dependency", from: "m2", to: "m3", linkType: "blocks" },
        { type: "dependency", from: "m3", to: "m1", linkType: "blocks" },
        { type: "dependency", from: "m1", to: "m3", linkType: "follows" },
      ],
    );
    const cycles = graph.errors.filter(({ reason }) => reason === "cycle");
    expect(cycles.map(({ keys }) => keys.length)).toEqual([2, 3]);
  });
});

describe("planStructuredImport acyclic dependencies", () => {
  it("accepts a node that is reached twice", () => {
    const graph = plan(
      [milestone("m1"), milestone("m2"), milestone("m3")],
      [
        { type: "dependency", from: "m1", to: "m2", linkType: "blocks" },
        { type: "dependency", from: "m1", to: "m3", linkType: "blocks" },
        { type: "dependency", from: "m2", to: "m3", linkType: "blocks" },
      ],
    );
    expect(graph.errors).toEqual([]);
  });
});

describe("planStructuredImport steps", () => {
  it("orders milestones, parents before children, then dependencies", () => {
    const graph = plan(
      [
        ticket("child", "subtask"),
        ticket("mid"),
        ticket("top", "epic"),
        ticket("other", "epic"),
        milestone("m1"),
        milestone("m2"),
      ],
      [
        { type: "parent", from: "child", to: "mid" },
        { type: "parent", from: "mid", to: "top" },
        { type: "dependency", from: "m1", to: "m2", linkType: "blocks" },
      ],
    );
    expect(graph.steps.map((step) => step.key)).toEqual([
      "milestone:m1",
      "milestone:m2",
      "ticket:top",
      "ticket:other",
      "ticket:mid",
      "ticket:child",
      "dependency:m1>m2:blocks",
    ]);
    expect(graph.steps.at(-1)).toMatchObject({
      kind: "dependency",
      label: "m1 blocks m2",
    });
  });

  it("terminates on a parent cycle", () => {
    const graph = plan(
      [ticket("a"), ticket("b")],
      [
        { type: "parent", from: "a", to: "b" },
        { type: "parent", from: "b", to: "a" },
      ],
    );
    expect(graph.steps).toHaveLength(2);
  });
});

describe("planStructuredImport wiki", () => {
  it("requires a known wiki project", () => {
    expect(reasons(plan([], [], { project: "", parentId: null }))).toEqual([
      "project_required",
    ]);
    expect(reasons(plan([], [], { project: "zzz", parentId: null }))).toEqual([
      "unknown_project",
    ]);
    expect(plan([], [], { project: "p", parentId: null }).errors).toEqual([]);
  });

  it("requires a wiki target for wiki sources", () => {
    const graph = plan([{ kind: "wiki", key: "a.md", content: "" }]);
    expect(reasons(graph)).toEqual(["wiki_target_required"]);
  });
});
