import { expect, it, vi } from "vitest";

import type * as EmployeeText from "./AgentEmployeeText";

import { AgentActivityService } from "./AgentActivityService";

import type { EmployeeStore } from "@/backend/database/repositories/employee/EmployeeStore";
import type { StoredAgentEmployee } from "@/backend/database/repositories/employee/AgentEmployeeRepository";
import type { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import type { AccountAccess } from "@/definition/Authorization";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

vi.mock("./AgentEmployeeText", async (importOriginal) => {
  const original = await importOriginal<typeof EmployeeText>();
  return {
    ...original,
    databaseTimeToIso: (time: string | null): string | null =>
      time === "0-unreadable" ? null : original.databaseTimeToIso(time),
  };
});

/** Matches any generated identifier. */
function anyId(): unknown {
  return expect.any(String);
}

const none = { state: "none", amount: null, isEstimated: false };

function activityStore(activity: object): EmployeeStore {
  return { activity: () => activity } as unknown as EmployeeStore;
}

it("sums the cost of the current month", async () => {
  const costSince = vi.fn(async () => ({ known: 1.5, unknownSessions: 2 }));
  const service = new AgentActivityService(
    activityStore({ costSince }),
    () => new Date("2026-03-15T10:00:00.000Z"),
  );

  const cost = await service.cost(stub<StoredAgentEmployee>({ userId: "a1" }));

  expect(cost).toEqual({ spent: 1.5, unknownSessions: 2, month: "2026-03" });
  expect(costSince).toHaveBeenCalledWith("a1", "2026-03-01 00:00:00");
});

it("uses the real clock by default", async () => {
  const costSince = vi.fn(async () => ({ known: 0, unknownSessions: 0 }));
  const service = new AgentActivityService(activityStore({ costSince }));

  const cost = await service.cost(stub<StoredAgentEmployee>({ userId: "a1" }));

  expect(cost.month).toMatch(/^\d{4}-\d{2}$/u);
});

it("records a learning run", async () => {
  const record = vi.fn(async () => undefined);
  const service = new AgentActivityService(activityStore({ record }));

  await service.recordLearning("a1", stub({ ok: true }));

  expect(record).toHaveBeenCalledWith("a1", {
    id: anyId(),
    kind: "learning",
    detail: JSON.stringify({ ok: true }),
    cost: none,
  });
});

it("records an access change with the person", async () => {
  const record = vi.fn(async () => undefined);
  const service = new AgentActivityService(activityStore({}));

  await service.recordAccessChange(activityStore({ record }), {
    agentId: "a1",
    from: null,
    to: "read" as never,
    actorId: "u1",
    actorName: "Ada Lovelace",
  });

  expect(record).toHaveBeenCalledWith("a1", {
    id: anyId(),
    kind: "access",
    detail: JSON.stringify({
      from: null,
      to: "read",
      actorId: "u1",
      person: "Ada Lovelace",
    }),
    cost: none,
  });
});

function administratorRepository(): {
  repository: AuthorizationRepository;
  record: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
} {
  const record = vi.fn(async () => undefined);
  const insert = vi.fn(async () => undefined);
  const repository = {
    employees: () => ({ activity: () => ({ record }) }),
    administrationActivity: () => ({ insert }),
  } as unknown as AuthorizationRepository;
  return { repository, record, insert };
}

it.each([
  [true, "administrator_granted", "admin.agents.grantAdministratorRights"],
  [false, "administrator_revoked", "admin.agents.revokeAdministratorRights"],
])(
  "records the administrator assignment %s",
  async (hasAdministratorRights, kind, operation) => {
    const { repository, record, insert } = administratorRepository();
    const service = new AgentActivityService(activityStore({}));

    await service.recordAdministratorChange(repository, {
      agentId: "a1",
      actor: stub<AccountAccess>({
        userId: "u1",
        firstName: "Ada",
        lastName: "",
      }),
      hasAdministratorRights,
      source: "web" as never,
    });

    expect(record).toHaveBeenCalledWith("a1", {
      id: anyId(),
      kind,
      detail: JSON.stringify({ actorId: "u1", person: "Ada" }),
      cost: none,
    });
    expect(insert).toHaveBeenCalledWith({
      actorId: "u1",
      operation,
      source: "web",
      result: {
        id: "a1",
        targetType: "person",
        changed: true,
        affectedUserIds: ["a1"],
      },
    });
  },
);

it("lists sessions, events and changes newest first", async () => {
  const cost = { state: "known", amount: 1, isEstimated: false };
  const activity = {
    sessions: vi.fn(async () => [
      {
        id: "s1",
        purpose: "learning",
        createdAt: "2026-01-01 10:00:00",
        state: "done",
        personName: "Ada",
        cost,
      },
      {
        id: "s2",
        purpose: "chat",
        createdAt: "0-unreadable",
        state: "open",
        personName: "Bob",
        cost,
      },
    ]),
    events: vi.fn(async () => [
      {
        id: "e1",
        kind: "access",
        createdAt: "2026-01-03T00:00:00.000Z",
        detail: "d",
        cost,
      },
      {
        id: "e2",
        kind: "access",
        createdAt: "0-unreadable",
        detail: "d",
        cost,
      },
    ]),
    changes: vi.fn(async () => [
      {
        id: "c1",
        kind: "ticket",
        createdAt: "2026-01-02 00:00:00",
        message: "m",
        workItemKey: "A B",
      },
      {
        id: "c2",
        kind: "ticket",
        createdAt: "2026-01-01 00:00:00",
        message: "m",
        workItemKey: null,
      },
      {
        id: "c3",
        kind: "wiki",
        createdAt: "2025-01-01 00:00:00",
        message: "m",
        workItemKey: "K",
      },
      {
        id: "c4",
        kind: "wiki",
        createdAt: "0-unreadable",
        message: "m",
        workItemKey: null,
      },
    ]),
  };
  const service = new AgentActivityService(activityStore(activity));

  const entries = await service.list("a1");

  expect(entries.map((entry) => entry.id)).toEqual([
    "event:e1",
    "change:c1",
    "session:s1",
    "change:c2",
    "change:c3",
    "session:s2",
    "event:e2",
    "change:c4",
  ]);
  expect(entries[1]).toMatchObject({ link: "/tasks/A%20B", cost: none });
  expect(entries[2]).toMatchObject({
    kind: "learning",
    at: "2026-01-01T10:00:00Z",
    detail: JSON.stringify({ state: "done", person: "Ada", isModelRun: true }),
  });
  expect(entries[3]?.link).toBeNull();
  expect(entries[4]?.link).toBeNull();
  expect(entries[5]).toMatchObject({ kind: "session", at: "0-unreadable" });
});
