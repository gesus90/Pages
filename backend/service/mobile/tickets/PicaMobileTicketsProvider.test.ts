import { describe, expect, it, vi } from "vitest";

import {
  ProjectAccessDeniedError,
  ProjectNotFoundError,
} from "@/backend/error/ProjectErrors";
import {
  WorkItemAccessDeniedError,
  WorkItemNotFoundError,
} from "@/backend/error/WorkItemErrors";

import { PagesPicaMobileTickets } from "./PicaMobileTicketsProvider";

import type { PicaMobileTicketsServices } from "./PicaMobileTicketsProvider";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const session = { userId: "u1", sessionToken: "t" };
const user = { id: "u1", isActive: true, mustChangePassword: false };

function item(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "i1",
    key: "TICKET-1",
    title: "Title",
    type: "task",
    statusKey: "open",
    statusName: "Open",
    isDone: false,
    projectId: "p1",
    projectName: "Project",
    assigneeId: "a1",
    assigneeName: "Ann",
    archivedAt: null,
    description: "text",
    ...overrides,
  };
}

function build(
  getByKey: () => Promise<unknown>,
  findSubtasks: () => Promise<unknown> = async () => [],
  authenticated: unknown = user,
): PagesPicaMobileTickets {
  const services = stub<PicaMobileTicketsServices>({
    authService: { getAuthenticatedUser: async () => authenticated },
    taskService: { getByKey, findSubtasks },
  });
  return new PagesPicaMobileTickets(async () => services);
}

describe("PagesPicaMobileTickets", () => {
  it("ends the session when the account no longer holds", async () => {
    const tickets = build(vi.fn(), vi.fn(), null);
    await expect(tickets.readTicket(session, "TICKET-1")).resolves.toEqual({
      kind: "sessionEnded",
    });
  });

  it("describes a ticket with assignee, children and a short description", async () => {
    const children = Array.from({ length: 22 }, (_, index) =>
      item({ key: `C-${String(index)}`, isDone: index % 2 === 0 }),
    );
    const tickets = build(
      async () => item({ archivedAt: "2026-01-01" }),
      async () => children,
    );
    const outcome = await tickets.readTicket(session, "TICKET-1");

    expect(outcome).toMatchObject({
      kind: "ready",
      payload: {
        access: "ok",
        ticket: {
          key: "TICKET-1",
          status: { key: "open", name: "Open", isDone: false },
          project: { id: "p1", name: "Project" },
          assignee: { id: "a1", name: "Ann" },
          archived: true,
          description: { text: "text", truncated: false },
          children: { total: 22, done: 11 },
        },
      },
    });
    const listed =
      outcome.kind === "ready" && outcome.payload.access === "ok"
        ? outcome.payload.ticket.children.items
        : [];
    expect(listed).toHaveLength(20);
    expect(listed[0]).toEqual({
      key: "C-0",
      title: "Title",
      status: { key: "open", name: "Open", isDone: true },
    });
  });

  it("leaves the assignee empty without an id or a name", async () => {
    for (const overrides of [{ assigneeId: null }, { assigneeName: null }]) {
      const outcome = await build(async () => item(overrides)).readTicket(
        session,
        "K",
      );
      expect(outcome).toMatchObject({
        payload: { ticket: { assignee: null } },
      });
    }
  });
});

describe("PagesPicaMobileTickets descriptions and failures", () => {
  it("truncates a long description and keeps a surrogate pair whole", async () => {
    const plain = await build(async () =>
      item({ description: "a".repeat(8_001) }),
    ).readTicket(session, "K");
    expect(plain).toMatchObject({
      payload: { ticket: { description: { truncated: true } } },
    });

    const pair = await build(async () =>
      item({ description: `${"a".repeat(7_999)}\u{1F600}b` }),
    ).readTicket(session, "K");
    expect(pair).toMatchObject({
      payload: {
        ticket: {
          description: { text: "a".repeat(7_999), truncated: true },
        },
      },
    });

    const whole = await build(async () =>
      item({ description: `${"a".repeat(7_998)}\u{1F600}b` }),
    ).readTicket(session, "K");
    expect(whole).toMatchObject({
      payload: {
        ticket: {
          description: {
            text: `${"a".repeat(7_998)}\u{1F600}`,
            truncated: true,
          },
        },
      },
    });
  });

  it("answers gone for a missing or hidden ticket", async () => {
    for (const error of [
      new WorkItemNotFoundError(),
      new WorkItemAccessDeniedError(),
      new ProjectNotFoundError(),
      new ProjectAccessDeniedError(),
    ]) {
      const tickets = build(async () => {
        throw error;
      });
      await expect(tickets.readTicket(session, "K")).resolves.toEqual({
        kind: "ready",
        payload: { access: "gone" },
      });
    }
  });

  it("rethrows another failure", async () => {
    const error = new Error("down");
    const tickets = build(async () => {
      throw error;
    });
    await expect(tickets.readTicket(session, "K")).rejects.toBe(error);
  });
});
