import { describe, expect, it, vi } from "vitest";

import {
  fingerprintOperation,
  OperationRecorder,
  StoredOperationFound,
} from "./AgentOperationRecorder";

import type { DatabaseTransaction } from "@/backend/database/Database";

const request = { operation: "ticket.create", operationId: "operation-1" };

function transactionWith(rows: readonly (readonly string[])[]): {
  readonly transaction: DatabaseTransaction;
  readonly execute: ReturnType<typeof vi.fn>;
} {
  const execute = vi.fn(async () => 1);
  const transaction = {
    query: vi.fn(async () => rows),
    execute,
  } as unknown as DatabaseTransaction;
  return { transaction, execute };
}

describe("fingerprintOperation", () => {
  it("is stable for equal requests and differs for others", () => {
    expect(fingerprintOperation(request)).toBe(fingerprintOperation(request));
    expect(fingerprintOperation(request)).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintOperation({ ...request, operationId: "other" })).not.toBe(
      fingerprintOperation(request),
    );
  });
});

describe("OperationRecorder", () => {
  it("stores the first result and exposes it", async () => {
    const { transaction, execute } = transactionWith([]);
    const recorder = new OperationRecorder<{ readonly id: string }>(
      "user-1",
      request,
    );
    await recorder.store(transaction, { id: "created" });
    expect(recorder.result).toEqual({ id: "created" });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("aborts with the stored operation when the ID was used before", async () => {
    const { transaction, execute } = transactionWith([
      ["fingerprint", "ticket.create", '{"id":"earlier"}'],
    ]);
    const recorder = new OperationRecorder<{ readonly id: string }>(
      "user-1",
      request,
    );
    const failure = await recorder
      .store(transaction, { id: "created" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StoredOperationFound);
    expect(failure instanceof StoredOperationFound && failure.stored).toEqual({
      fingerprint: "fingerprint",
      operation: "ticket.create",
      resultJson: '{"id":"earlier"}',
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
