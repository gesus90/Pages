import { describe, expect, it, vi } from "vitest";

import { AgentMilestoneService } from "./AgentMilestoneService";
import { AgentTicketAnnouncer } from "./AgentTicketAnnouncer";
import { AgentTicketTransaction } from "./AgentTicketTransaction";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { AgentIdentity } from "@/definition/McpAuthorization";
import type { MilestoneDependency } from "@/definition/Task";
import type { User } from "@/definition/User";
import type { AgentTaskContext } from "./AgentTaskAccess";
import type {
  AgentTicketCompleted,
  AgentTicketRun,
} from "./AgentTicketTransaction";

const actor: User = {
  id: "user-1",
  username: "agent",
  displayName: "Agent",
  role: "employee",
  isActive: true,
  mustChangePassword: false,
};

const identity: AgentIdentity = {
  userId: "user-1",
  isAdmin: false,
  permissions: [],
};

const dependency: MilestoneDependency = {
  id: "dependency-1",
  projectId: "project-1",
  sourceId: "milestone-1",
  targetId: "milestone-2",
  linkType: "blocks",
  createdAt: "2026-01-01T00:00:00Z",
};

const tasks = {
  createMilestone: vi.fn(async () => ({ id: "milestone-1", projectId: "p" })),
  updateMilestoneField: vi.fn(async () => ({
    milestone: { id: "milestone-1", projectId: "project-1" },
    isChanged: true,
  })),
  addDependency: vi.fn(async () => dependency),
  findDependencies: vi.fn(async () => [dependency]),
  removeDependency: vi.fn(async () => {}),
};
const getById = vi.fn(async () => ({}));

const context = {
  actor,
  tasks,
  projects: { getById },
} as unknown as AgentTaskContext;

/** Runs the work of a run against the fake context, as the real transaction would. */
class FakeTransaction extends AgentTicketTransaction {
  public readonly scopes: DatabaseTransaction[] = [];

  /** Creates a transaction that never opens a database transaction. */
  public constructor() {
    super({ transaction: () => Promise.reject(new Error("unused")) });
  }

  /** Runs the work as if the transaction was opened. */
  public override async run<Result>(
    run: AgentTicketRun<Result>,
  ): Promise<AgentTicketCompleted<Result>> {
    return this.runWithin({} as unknown as DatabaseTransaction, run);
  }

  /** Runs the work inside the given transaction of the caller. */
  public override async runWithin<Result>(
    transaction: DatabaseTransaction,
    run: AgentTicketRun<Result>,
  ): Promise<AgentTicketCompleted<Result>> {
    this.scopes.push(transaction);
    const outcome = await run.work(context);
    await run.revisit(context, outcome.result);
    return { ...outcome, actor };
  }
}

function serviceFixture(): {
  service: AgentMilestoneService;
  invalidate: ReturnType<typeof vi.fn>;
} {
  const invalidate = vi.fn();
  const announcer = new AgentTicketAnnouncer({
    events: { publish: vi.fn() } as unknown as ConstructorParameters<
      typeof AgentTicketAnnouncer
    >[0]["events"],
    cache: { invalidateWorkItems: invalidate },
    publisher: null,
  });
  return {
    service: new AgentMilestoneService({
      transaction: new FakeTransaction(),
      announcer,
    }),
    invalidate,
  };
}

describe("AgentMilestoneService writes", () => {
  it("creates a milestone and announces it", async () => {
    const { service, invalidate } = serviceFixture();
    const response = await service.apply(identity, "milestone.create", {
      operationId: "op",
      projectId: "project-1",
      name: "Name",
      description: "",
      startAt: null,
      dueAt: null,
    });
    expect(response).toEqual({
      apiVersion: "1",
      result: { milestoneId: "milestone-1", projectId: "p" },
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(getById).toHaveBeenCalledWith(actor, "p");
  });

  it("changes one field and reports whether it changed", async () => {
    const { service } = serviceFixture();
    const parameters = {
      operationId: "op",
      milestoneId: "milestone-1",
      expectedName: "Old",
      name: "New",
    };
    const response = await service.apply(
      identity,
      "milestone.setName",
      parameters,
    );
    expect(response.result).toEqual({
      milestoneId: "milestone-1",
      projectId: "project-1",
      field: "name",
      changed: true,
    });
  });

  it("does not announce an unchanged field", async () => {
    tasks.updateMilestoneField.mockResolvedValueOnce({
      milestone: { id: "milestone-1", projectId: "project-1" },
      isChanged: false,
    });
    const { service, invalidate } = serviceFixture();
    await service.apply(identity, "milestone.setName", {
      operationId: "op",
      milestoneId: "milestone-1",
      expectedName: "Old",
      name: "Old",
    });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("adds a dependency", async () => {
    const { service } = serviceFixture();
    const response = await service.apply(identity, "milestone.dependency.add", {
      operationId: "op",
      projectId: "project-1",
      sourceId: "milestone-1",
      targetId: "milestone-2",
      linkType: "blocks",
    });
    expect(response.result).toMatchObject({
      dependencyId: "dependency-1",
      removed: false,
    });
  });
});

describe("AgentMilestoneService dependencies", () => {
  it("removes a dependency it can read", async () => {
    const { service } = serviceFixture();
    const response = await service.apply(
      identity,
      "milestone.dependency.remove",
      {
        operationId: "op",
        projectId: "project-1",
        dependencyId: "dependency-1",
      },
    );
    expect(response.result).toMatchObject({
      dependencyId: "dependency-1",
      removed: true,
    });
    expect(tasks.removeDependency).toHaveBeenCalledWith(
      actor,
      "project-1",
      "dependency-1",
    );
  });

  it("reports a missing dependency as not found", async () => {
    const { service } = serviceFixture();
    await expect(
      service.apply(identity, "milestone.dependency.remove", {
        operationId: "op",
        projectId: "project-1",
        dependencyId: "unknown",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("creates and links inside a caller's transaction", async () => {
    const { service } = serviceFixture();
    const transaction = {} as unknown as DatabaseTransaction;
    const created = await service.createWithin(transaction, "user-1", {
      operationId: "op",
      projectId: "project-1",
      name: "Name",
      description: "",
      startAt: null,
      dueAt: null,
    });
    expect(created.event).toEqual({
      type: "milestone.created",
      id: "milestone-1",
    });
    const linked = await service.linkWithin(transaction, "user-1", {
      operationId: "op",
      projectId: "project-1",
      sourceId: "milestone-1",
      targetId: "milestone-2",
      linkType: "blocks",
    });
    expect(linked.event).toEqual({
      type: "milestone.updated",
      id: "milestone-1",
    });
  });
});
