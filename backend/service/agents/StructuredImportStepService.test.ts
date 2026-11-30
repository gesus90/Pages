import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  compareDependencyTarget,
  compareMilestoneTarget,
  compareTicketTarget,
} from "./StructuredImportDecision";
import { StructuredImportStepService } from "./StructuredImportStepService";

import type { AgentIdentity } from "@/definition/McpAuthorization";
import type {
  StructuredRun,
  StructuredStepDependencies,
} from "./StructuredImportStepService";
import type { StructuredStep } from "./StructuredImportPlanner";

const imports = vi.hoisted(() => ({
  findStoredItem: vi.fn(),
  recordStructuredItem: vi.fn(),
  findSource: vi.fn(),
  insertSource: vi.fn(),
  refreshSource: vi.fn(),
  touchSource: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/database/repositories/agents/AgentImportRepository", () => ({
  AgentImportRepository: class {
    public readonly findStoredItem = imports.findStoredItem;
    public readonly recordStructuredItem = imports.recordStructuredItem;
  },
}));
vi.mock("./AgentTransactionScope", () => ({
  agentTransactionScope: vi.fn((transaction: unknown) => transaction),
}));
vi.mock("./StructuredImportEnvironment", () => ({
  createStructuredImportEnvironment: vi.fn(async () => ({ imports })),
}));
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
const ticket: StructuredStep = {
  kind: "ticket",
  key: "ticket:t",
  name: "t",
  project: "p",
  label: "T",
};
const dependency: StructuredStep = {
  kind: "dependency",
  key: "dependency:a>b",
  name: "a>b",
  project: "p",
  label: "D",
  from: "a",
  to: "b",
  linkType: "blocks",
};

function runOf(overrides: Partial<StructuredRun> = {}): StructuredRun {
  return {
    id: "run",
    userId: "u1",
    projectIds: new Map([["p", "pid"]]),
    graph: {
      sources: {
        milestones: new Map([
          [
            "m",
            { name: "M", description: "d", startAt: null, dueAt: "2030-01-01" },
          ],
        ]),
        tickets: new Map([
          ["t", { type: "task", title: "T", description: "d" }],
        ]),
      },
      parents: new Map([["t", "parent"]]),
      milestones: new Map([["t", "ms"]]),
    },
    ...overrides,
  } as unknown as StructuredRun;
}

const transaction = {};
const dependencies = {
  database: {
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) =>
      work(transaction),
    ),
  },
  tickets: { createWithin: vi.fn() },
  milestones: { createWithin: vi.fn(), linkWithin: vi.fn() },
  announcer: { announce: vi.fn() },
};
const service = new StructuredImportStepService(
  dependencies as unknown as StructuredStepDependencies,
);
function identityOf(userId: string): AgentIdentity {
  const identity: unknown = { userId };
  return identity as AgentIdentity;
}

const verify = vi.fn(async () => identityOf("u1"));

function byKey(
  table: Record<string, object | null>,
): (...call: string[]) => Promise<object | null> {
  return async (...call) => table[call[1] ?? ""] ?? null;
}

function stored(targetId: string | null): object | null {
  return targetId === null
    ? null
    : { kind: "ticket", action: "created", targetId };
}

function recorded(): unknown {
  return imports.recordStructuredItem.mock.calls[0]?.[2];
}

beforeEach(() => {
  vi.clearAllMocks();
  imports.findStoredItem.mockResolvedValue(null);
  imports.findSource.mockResolvedValue(null);
  verify.mockResolvedValue(identityOf("u1"));
});

describe("apply", () => {
  it("skips a step whose outcome is recorded", async () => {
    imports.findStoredItem.mockResolvedValue({});
    await service.apply(runOf(), milestone, 0, verify);
    expect(imports.recordStructuredItem).not.toHaveBeenCalled();
    expect(dependencies.announcer.announce).not.toHaveBeenCalled();
  });

  it("creates a milestone and announces it", async () => {
    const completed = { result: { milestoneId: "mid" } };
    dependencies.milestones.createWithin.mockResolvedValue(completed);
    await service.apply(runOf(), milestone, 3, verify);
    expect(dependencies.milestones.createWithin).toHaveBeenCalledWith(
      transaction,
      "u1",
      expect.objectContaining({ projectId: "pid", name: "M" }),
    );
    expect(imports.insertSource).toHaveBeenCalledWith(
      expect.objectContaining({ targetKind: "milestone", targetId: "mid" }),
    );
    expect(imports.recordStructuredItem).toHaveBeenCalledWith(
      "run",
      3,
      expect.objectContaining({ action: "created", targetId: "mid" }),
    );
    expect(dependencies.announcer.announce).toHaveBeenCalledWith(completed);
  });

  it("creates a ticket below its resolved parent and milestone", async () => {
    imports.findStoredItem.mockImplementation(
      byKey({
        "ticket:parent": stored("parent-id"),
        "milestone:ms": {
          kind: "milestone",
          action: "created",
          targetId: "ms-id",
        },
      }),
    );
    dependencies.tickets.createWithin.mockResolvedValue({
      result: { ticketId: "tid", key: "PRJ-1", link: "/t" },
    });
    await service.apply(runOf(), ticket, 0, verify);
    expect(dependencies.tickets.createWithin).toHaveBeenCalledWith(
      transaction,
      "u1",
      expect.objectContaining({
        parent: { id: "parent-id" },
        milestoneId: "ms-id",
      }),
    );
    expect(recorded()).toMatchObject({
      targetId: "tid",
      key: "PRJ-1",
      parentId: "parent-id",
      milestoneId: "ms-id",
    });
  });

  it("creates a ticket without parent and milestone", async () => {
    dependencies.tickets.createWithin.mockResolvedValue({
      result: { ticketId: "tid", key: "PRJ-1", link: "/t" },
    });
    const run = runOf();
    (run.graph.parents as Map<string, string>).clear();
    (run.graph.milestones as Map<string, string>).clear();
    await service.apply(run, ticket, 0, verify);
    expect(dependencies.tickets.createWithin).toHaveBeenCalledWith(
      transaction,
      "u1",
      expect.objectContaining({ parent: null, milestoneId: null }),
    );
  });

  it("links the milestones of a dependency", async () => {
    const milestoneItem = (targetId: string): object => ({
      kind: "milestone",
      action: "created",
      targetId,
    });
    imports.findStoredItem.mockImplementation(
      byKey({
        "milestone:a": milestoneItem("milestone:a"),
        "milestone:b": milestoneItem("milestone:b"),
      }),
    );
    dependencies.milestones.linkWithin.mockResolvedValue({
      result: { dependencyId: "dep" },
    });
    await service.apply(runOf(), dependency, 0, verify);
    expect(dependencies.milestones.linkWithin).toHaveBeenCalledWith(
      transaction,
      "u1",
      expect.objectContaining({
        sourceId: "milestone:a",
        targetId: "milestone:b",
        linkType: "blocks",
      }),
    );
    expect(imports.insertSource).toHaveBeenCalledWith(
      expect.objectContaining({ targetKind: "dependency", targetId: "dep" }),
    );
  });
});

describe("apply failures", () => {
  it("records a blocked step as a conflict", async () => {
    await service.apply(runOf(), ticket, 1, verify);
    expect(imports.recordStructuredItem).toHaveBeenCalledWith(
      "run",
      1,
      expect.objectContaining({
        action: "conflict",
        reason: "blocked",
        errorCode: "CONFLICT",
      }),
    );
  });

  it("records a business failure as failed", async () => {
    dependencies.milestones.createWithin.mockRejectedValue(
      new AgentOperationError("FORBIDDEN"),
    );
    await service.apply(runOf(), milestone, 0, verify);
    expect(recorded()).toMatchObject({
      action: "failed",
      errorCode: "FORBIDDEN",
      reason: null,
    });
  });

  it("does not record a failure twice", async () => {
    dependencies.milestones.createWithin.mockRejectedValue(
      new AgentOperationError("FORBIDDEN"),
    );
    imports.findStoredItem
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({});
    await service.apply(runOf(), milestone, 0, verify);
    expect(imports.recordStructuredItem).not.toHaveBeenCalled();
  });

  it("records a changed credential as invalid", async () => {
    verify.mockResolvedValue(identityOf("other"));
    await service.apply(runOf(), milestone, 0, verify);
    expect(recorded()).toMatchObject({ errorCode: "AUTH_INVALID" });
  });

  it("rethrows what is not a business failure", async () => {
    dependencies.milestones.createWithin.mockRejectedValue(new Error("db"));
    await expect(service.apply(runOf(), milestone, 0, verify)).rejects.toThrow(
      "db",
    );
  });

  it("fails sources of unknown projects and missing sources", async () => {
    await service.apply(runOf({ projectIds: new Map() }), milestone, 0, verify);
    expect(recorded()).toMatchObject({ errorCode: "INVALID_REQUEST" });
    vi.clearAllMocks();
    imports.findStoredItem.mockResolvedValue(null);
    imports.findSource.mockResolvedValue(null);
    const run = runOf();
    (run.graph.sources.milestones as Map<string, unknown>).clear();
    (run.graph.sources.tickets as Map<string, unknown>).clear();
    await service.apply(run, milestone, 0, verify);
    expect(recorded()).toMatchObject({ errorCode: "INVALID_REQUEST" });
    vi.clearAllMocks();
    imports.findStoredItem.mockResolvedValue(null);
    imports.findSource.mockResolvedValue(null);
    const noParents = runOf();
    (noParents.graph.parents as Map<string, string>).clear();
    (noParents.graph.milestones as Map<string, string>).clear();
    (noParents.graph.sources.tickets as Map<string, unknown>).clear();
    await service.apply(noParents, ticket, 0, verify);
    expect(recorded()).toMatchObject({ errorCode: "INVALID_REQUEST" });
  });
});

describe("apply of mapped sources", () => {
  const unchanged: unknown = {
    action: "unchanged",
    reason: null,
    shouldRefresh: false,
  };

  function mapped(resultJson: string, targetId = "target"): void {
    imports.findSource.mockResolvedValue({ targetId, resultJson });
  }

  beforeEach(() => {
    imports.findStoredItem.mockImplementation(
      byKey({
        "ticket:parent": stored("x"),
        "milestone:ms": stored("x"),
        "milestone:a": stored("x"),
        "milestone:b": stored("x"),
      }),
    );
  });

  it("touches an unchanged milestone", async () => {
    mapped(JSON.stringify({ key: "K", link: "/l" }));
    vi.mocked(compareMilestoneTarget).mockResolvedValue(unchanged as never);
    await service.apply(runOf(), milestone, 0, verify);
    expect(imports.touchSource).toHaveBeenCalledWith(
      "pid",
      "milestone:m",
      "run",
    );
    expect(recorded()).toMatchObject({
      action: "skipped",
      targetId: "target",
      key: "K",
      link: "/l",
    });
  });

  it("refreshes the baseline when the target shows the source", async () => {
    mapped("{}");
    vi.mocked(compareDependencyTarget).mockResolvedValue({
      action: "unchanged",
      reason: null,
      shouldRefresh: true,
    });
    await service.apply(runOf(), dependency, 0, verify);
    expect(imports.refreshSource).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceKey: "dependency:a>b",
        contentHash: "hash",
      }),
    );
  });

  it("records a conflict without a target that is gone", async () => {
    mapped('{"key":1,"link":2}');
    vi.mocked(compareTicketTarget).mockResolvedValue({
      action: "conflict",
      reason: "target_removed",
      shouldRefresh: false,
    });
    await service.apply(runOf(), ticket, 0, verify);
    expect(recorded()).toMatchObject({
      action: "conflict",
      reason: "target_removed",
      targetId: null,
      key: null,
      link: null,
      parentId: "x",
    });
    expect(imports.touchSource).not.toHaveBeenCalled();
  });

  it("reads a stored creation that is not an object", async () => {
    mapped("null");
    vi.mocked(compareTicketTarget).mockResolvedValue(unchanged as never);
    await service.apply(runOf(), ticket, 0, verify);
    expect(recorded()).toMatchObject({ action: "skipped", key: null });
  });
});
