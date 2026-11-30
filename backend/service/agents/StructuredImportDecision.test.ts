import { describe, expect, it, vi } from "vitest";

import { WorkItemNotFoundError } from "@/backend/error/WorkItemErrors";

import {
  compareDependencyTarget,
  compareMilestoneTarget,
  compareTicketTarget,
  structuredStepHash,
} from "./StructuredImportDecision";

import type { StoredAgentImportSource } from "@/backend/database/repositories/agents/AgentImportRepository";
import type { StructuredImportEnvironment } from "./StructuredImportEnvironment";
import type {
  StructuredDependencyStep,
  StructuredImportGraph,
  StructuredObjectStep,
} from "./StructuredImportPlanner";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const ticketSource = {
  kind: "ticket",
  key: "t",
  project: "p",
  type: "task",
  title: " T ",
  description: " D ",
};
const milestoneSource = {
  kind: "milestone",
  key: "m",
  project: "p",
  name: "M",
  description: " D ",
  startAt: " 2025-01-01 ",
  dueAt: " ",
};

const graph = {
  sources: {
    projects: new Map(),
    tickets: new Map([["t", ticketSource]]),
    milestones: new Map([["m", milestoneSource]]),
  },
  parents: new Map([["t", "e"]]),
  milestones: new Map([["t", "m"]]),
} as unknown as StructuredImportGraph;

const ticketStep: StructuredObjectStep = {
  kind: "ticket",
  key: "ticket:t",
  name: "t",
  project: "p",
  label: "T",
};
const milestoneStep: StructuredObjectStep = {
  kind: "milestone",
  key: "milestone:m",
  name: "m",
  project: "p",
  label: "M",
};
const dependencyStep: StructuredDependencyStep = {
  kind: "dependency",
  key: "dependency:a>b:blocks",
  name: "a",
  project: "p",
  label: "x",
  from: "a",
  to: "b",
  linkType: "blocks",
};

function mapping(
  targetKind: string,
  contentHash = "h",
): StoredAgentImportSource {
  return {
    projectId: "pid",
    sourceKey: "k",
    targetKind,
    targetId: "x1",
    contentHash,
    targetRevision: 1,
    resultJson: "{}",
    lastRunId: "r",
  };
}

const IDS = new Map([["p", "pid"]]);

describe("structuredStepHash", () => {
  it("is stable and bound to the fields of each kind", () => {
    const ticket = structuredStepHash(ticketStep, graph, IDS);
    expect(ticket).toMatch(/^[a-f0-9]{64}$/);
    expect(structuredStepHash(ticketStep, graph, IDS)).toBe(ticket);
    expect(structuredStepHash(ticketStep, graph, new Map())).not.toBe(ticket);
    expect(structuredStepHash(milestoneStep, graph, IDS)).not.toBe(ticket);
    expect(structuredStepHash(dependencyStep, graph, IDS)).toMatch(/^[a-f0-9]/);
  });

  it("copes with sources missing from the graph and unparented tickets", () => {
    const lone = {
      ...graph,
      parents: new Map(),
      milestones: new Map(),
    } as unknown as StructuredImportGraph;
    const missing = {
      ...graph,
      sources: {
        projects: new Map(),
        tickets: new Map(),
        milestones: new Map(),
      },
    } as unknown as StructuredImportGraph;
    expect(structuredStepHash(ticketStep, lone, IDS)).not.toBe(
      structuredStepHash(ticketStep, graph, IDS),
    );
    expect(structuredStepHash(ticketStep, missing, IDS)).toMatch(/^[a-f0-9]/);
    expect(structuredStepHash(milestoneStep, missing, IDS)).toMatch(
      /^[a-f0-9]/,
    );
  });
});

function environment(tasks: object): StructuredImportEnvironment {
  return Object.assign(Object.create(null), {
    actor: { id: "u" },
    tasks: { tasks },
  });
}

const SHOWN = {
  type: "task",
  title: "T",
  description: "D",
  parentId: "pe",
  milestoneId: "pm",
};

async function ticketState(
  ticket: object | Error,
  stored: StoredAgentImportSource,
  hash = "h",
  step = ticketStep,
): ReturnType<typeof compareTicketTarget> {
  const getById =
    ticket instanceof Error
      ? vi.fn().mockRejectedValue(ticket)
      : vi.fn().mockResolvedValue(ticket);
  return compareTicketTarget(environment({ getById }), stored, {
    step,
    graph,
    hash,
    resolved: { parentId: "pe", milestoneId: "pm" },
  });
}

describe("compareTicketTarget", () => {
  it("reports a removed target for a missing source or other kind", async () => {
    const removed = { action: "conflict", reason: "target_removed" };
    expect(
      await ticketState(SHOWN, mapping("ticket"), "h", {
        ...ticketStep,
        name: "zzz",
      }),
    ).toMatchObject(removed);
    expect(await ticketState(SHOWN, mapping("milestone"))).toMatchObject(
      removed,
    );
  });

  it("maps a missing ticket to removed and rethrows other errors", async () => {
    expect(
      await ticketState(new WorkItemNotFoundError(), mapping("ticket")),
    ).toMatchObject({ reason: "target_removed" });
    await expect(
      ticketState(new Error("boom"), mapping("ticket")),
    ).rejects.toThrow("boom");
  });

  it("compares the fields of the ticket", async () => {
    expect(await ticketState(SHOWN, mapping("ticket"))).toEqual({
      action: "unchanged",
      reason: null,
      shouldRefresh: false,
    });
    expect(await ticketState(SHOWN, mapping("ticket", "old"))).toMatchObject({
      action: "unchanged",
      shouldRefresh: true,
    });
    expect(
      await ticketState({ ...SHOWN, title: "x" }, mapping("ticket")),
    ).toMatchObject({ action: "conflict", reason: "target_changed" });
    expect(
      await ticketState({ ...SHOWN, title: "x" }, mapping("ticket", "old")),
    ).toMatchObject({ action: "conflict", reason: "source_changed" });
  });

  it("detects every differing field", async () => {
    for (const change of [
      { type: "epic" },
      { description: "x" },
      { parentId: "x" },
      { milestoneId: "x" },
    ])
      expect(
        await ticketState({ ...SHOWN, ...change }, mapping("ticket")),
      ).toMatchObject({ action: "conflict" });
  });
});

const MILESTONE_SHOWN = {
  id: "x1",
  name: "M",
  description: "D",
  startAt: "2025-01-01",
  dueAt: null,
};

async function milestoneState(
  milestones: object[],
  stored: StoredAgentImportSource,
  step = milestoneStep,
): ReturnType<typeof compareMilestoneTarget> {
  const findMilestones = vi.fn().mockResolvedValue(milestones);
  return compareMilestoneTarget(environment({ findMilestones }), stored, {
    step,
    graph,
    hash: "h",
    projectId: "pid",
  });
}

describe("compareMilestoneTarget", () => {
  it("reports removed for a missing source, kind or milestone", async () => {
    expect(
      await milestoneState([MILESTONE_SHOWN], mapping("milestone"), {
        ...milestoneStep,
        name: "zzz",
      }),
    ).toMatchObject({ reason: "target_removed" });
    expect(
      await milestoneState([MILESTONE_SHOWN], mapping("ticket")),
    ).toMatchObject({ reason: "target_removed" });
    expect(await milestoneState([], mapping("milestone"))).toMatchObject({
      reason: "target_removed",
    });
  });

  it("compares the fields of the milestone", async () => {
    expect(
      await milestoneState([MILESTONE_SHOWN], mapping("milestone")),
    ).toMatchObject({ action: "unchanged" });
    for (const change of [
      { name: "x" },
      { description: "x" },
      { startAt: "x" },
      { dueAt: "x" },
    ])
      expect(
        await milestoneState(
          [{ ...MILESTONE_SHOWN, ...change }],
          mapping("milestone"),
        ),
      ).toMatchObject({ action: "conflict" });
  });
});

describe("compareDependencyTarget", () => {
  const input = { step: dependencyStep, hash: "h", projectId: "pid" };

  it("reports removed for another kind or a missing link", async () => {
    const findDependencies = vi.fn().mockResolvedValue([{ id: "other" }]);
    const env = environment({ findDependencies });
    expect(
      await compareDependencyTarget(env, mapping("ticket"), input),
    ).toMatchObject({ reason: "target_removed" });
    expect(
      await compareDependencyTarget(env, mapping("dependency"), input),
    ).toMatchObject({ reason: "target_removed" });
  });

  it("is unchanged while the link exists", async () => {
    const findDependencies = vi.fn().mockResolvedValue([{ id: "x1" }]);
    expect(
      await compareDependencyTarget(
        environment({ findDependencies }),
        mapping("dependency", "old"),
        input,
      ),
    ).toEqual({ action: "unchanged", reason: null, shouldRefresh: true });
  });
});
