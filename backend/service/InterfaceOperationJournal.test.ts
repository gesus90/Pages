import { describe, expect, it, vi, type Mock } from "vitest";
import { z } from "zod";

import {
  OperationReusedError,
  recordInterfaceOperation,
  replayInterfaceOperation,
} from "./InterfaceOperationJournal";

import type { AgentOperationKeyRepository } from "@/backend/database/repositories/agents/AgentOperationKeyRepository";

const OPERATION = {
  userId: "u1",
  operation: "ui.wiki.save",
  operationId: "op1",
  request: { a: 1 },
};
const SCHEMA = z.object({ value: z.number() });

function createKeys(): Record<"find" | "insert" | "removeOlder", Mock> {
  return {
    find: vi.fn(),
    insert: vi.fn().mockResolvedValue(undefined),
    removeOlder: vi.fn().mockResolvedValue(undefined),
  };
}

describe("InterfaceOperationJournal", () => {
  it("records a result and prunes old entries", async () => {
    const keys = createKeys();

    await recordInterfaceOperation(
      keys as unknown as AgentOperationKeyRepository,
      OPERATION,
      { value: 1 },
    );

    expect(keys.removeOlder).toHaveBeenCalledWith(
      "u1",
      "ui.wiki.save",
      expect.any(Number),
    );
    expect(keys.insert).toHaveBeenCalledWith(
      "u1",
      "op1",
      expect.objectContaining({
        operation: "ui.wiki.save",
        resultJson: '{"value":1}',
      }),
    );
  });

  it("replays a stored result of the same save", async () => {
    const keys = createKeys();
    await recordInterfaceOperation(
      keys as unknown as AgentOperationKeyRepository,
      OPERATION,
      { value: 7 },
    );
    keys.find.mockResolvedValue(keys.insert.mock.calls[0]?.[2]);

    await expect(
      replayInterfaceOperation(
        keys as unknown as AgentOperationKeyRepository,
        OPERATION,
        SCHEMA,
      ),
    ).resolves.toEqual({ value: 7 });
  });

  it("returns null for an unknown operation", async () => {
    const keys = createKeys();
    keys.find.mockResolvedValue(null);

    await expect(
      replayInterfaceOperation(
        keys as unknown as AgentOperationKeyRepository,
        OPERATION,
        SCHEMA,
      ),
    ).resolves.toBeNull();
  });

  it("refuses an operation ID used for another save", async () => {
    const keys = createKeys();
    keys.find.mockResolvedValue({
      operation: "other",
      fingerprint: "x",
      resultJson: "{}",
    });

    await expect(
      replayInterfaceOperation(
        keys as unknown as AgentOperationKeyRepository,
        OPERATION,
        SCHEMA,
      ),
    ).rejects.toBeInstanceOf(OperationReusedError);
  });

  it("refuses an operation ID with a different request", async () => {
    const keys = createKeys();
    keys.find.mockResolvedValue({
      operation: OPERATION.operation,
      fingerprint: "different",
      resultJson: "{}",
    });

    await expect(
      replayInterfaceOperation(
        keys as unknown as AgentOperationKeyRepository,
        OPERATION,
        SCHEMA,
      ),
    ).rejects.toBeInstanceOf(OperationReusedError);
  });
});
