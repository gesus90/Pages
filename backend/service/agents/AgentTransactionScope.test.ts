import { describe, expect, it, vi } from "vitest";

import { agentTransactionScope } from "./AgentTransactionScope";

import type { DatabaseTransaction } from "@/backend/database/Database";

describe("agentTransactionScope", () => {
  it("reuses the locked transaction for nested work", async () => {
    const transaction = {
      agentFiles: "files",
      onCommit: vi.fn(),
      onRollback: vi.fn(),
      execute: vi.fn(async () => "executed"),
      query: vi.fn(async () => "queried"),
    } as unknown as DatabaseTransaction;
    const scope = agentTransactionScope(transaction);
    expect(scope.agentFiles).toBe("files");
    expect(scope.onCommit).toBe(transaction.onCommit);
    expect(scope.onRollback).toBe(transaction.onRollback);
    await expect(scope.execute("sql")).resolves.toBe("executed");
    await expect(scope.query("sql")).resolves.toBe("queried");
    const work = async (connection: unknown): Promise<unknown> => connection;
    await expect(scope.transaction(work)).resolves.toBe(transaction);
    await expect(scope.readTransaction(work)).resolves.toBe(transaction);
  });
});
