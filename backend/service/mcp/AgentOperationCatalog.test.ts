import { describe, expect, it } from "vitest";

import {
  ownerOperations,
  PROJECT_NAMES_OPERATION,
  readingOperations,
  sessionOperations,
} from "./AgentOperationCatalog";

import type { AgentRunScope } from "@/definition/McpAuthorization";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function scope(
  reach: "tickets" | "read" | "full",
  operations: readonly string[] = [],
): AgentRunScope {
  return stub<AgentRunScope>({ reach, operations });
}

describe("operation catalog", () => {
  it("offers administrator operations only to administrators", () => {
    const admin = ownerOperations(true);
    const plain = ownerOperations(false);
    expect(admin.length).toBeGreaterThan(plain.length);
    expect(plain).toContain(PROJECT_NAMES_OPERATION);
    expect(plain).not.toContain("admin.users.list");
    expect(admin).toContain("admin.users.list");
    expect(readingOperations(true).length).toBeGreaterThan(
      readingOperations(false).length,
    );
  });

  it("limits the tickets reach to the listed operations plus the step reports", () => {
    const operations = sessionOperations(
      scope("tickets", ["ticket.work.read", "chat.sessions.delete"]),
      false,
    );
    expect(operations).toContain("ticket.work.read");
    expect(operations).not.toContain("chat.sessions.delete");
    expect(operations).toContain("run.step.report");
  });

  it("gives a read session reads only and hides plan internals", () => {
    const operations = sessionOperations(scope("read"), false);
    expect(operations).toContain("ticket.work.read");
    expect(operations).not.toContain("ticket.work.save");
    expect(operations).not.toContain("plans.templates.list");
    expect(operations).not.toContain("plans.run.logs.read");
  });

  it("gives a full session the executor operations without commands", () => {
    const operations = sessionOperations(scope("full"), true);
    expect(operations).toContain("ticket.work.save");
    expect(operations).not.toContain("plans.control.read");
  });

  it("lets a management session read diagnostics, except on the tickets reach", () => {
    const management = sessionOperations(scope("read"), false, true);
    expect(management).toContain("plans.run.logs.read");
    const full = sessionOperations(scope("full"), false, true);
    expect(full).toContain("plans.run.diagnostics.read");
    const tickets = sessionOperations(
      scope("tickets", ["plans.run.logs.read"]),
      false,
      true,
    );
    expect(tickets).not.toContain("plans.run.logs.read");
  });
});
