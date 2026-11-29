import { expect, it, vi } from "vitest";

import { PicaStorageService } from "./PicaStorageService";

import type { PicaStorageCall } from "./PicaStorageService";
import type { PicaStorageFiles } from "./PicaStorageHandlers";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { StorageResult } from "@/definition/GoogleDriveFiles";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const FUTURE = "2999-01-01T00:00:00.000Z";

function contextOf(sessionId = "s1"): RuntimeExecutionContext {
  return doubleOf<RuntimeExecutionContext>({
    userId: "u1",
    sessionId,
    runId: "run",
  });
}

function filesOf(
  stat: (ref: string) => Promise<unknown>,
  isSimulation = false,
): PicaStorageFiles {
  return doubleOf<PicaStorageFiles>({
    reader: { stat },
    writer: {},
    capabilities: vi.fn(),
    isSimulation,
  });
}

function callOf(
  turnId: string,
  message: string,
  sessionId = "s1",
  ref = "a",
): PicaStorageCall {
  return {
    tool: "storage_stat",
    parameters: { ref },
    context: contextOf(sessionId),
    turn: { id: turnId, message, confirmation: null },
  };
}

function confirmation(expiresAt = FUTURE, token = "secret-token"): unknown {
  return {
    token,
    action: "trash",
    target: { ref: "a" },
    scope: null,
    expiresAt,
  };
}

function failure(
  code: string,
  extra: Record<string, unknown> = {},
): StorageResult<unknown> {
  return doubleOf<StorageResult<unknown>>({
    ok: false,
    error: { code, ...extra },
  });
}

it("returns a result with the simulation flag", async () => {
  const service = new PicaStorageService(
    filesOf(async () => ({ ok: true, value: { name: "a" } }), true),
  );

  await expect(service.run(callOf("t1", "x"))).resolves.toEqual({
    ok: true,
    result: JSON.stringify({ name: "a", simulation: true }),
    error: null,
  });
});

it("wraps a value that is no object", async () => {
  const service = new PicaStorageService(
    filesOf(async () => ({ ok: true, value: null })),
  );

  const outcome = await service.run(callOf("t1", "x"));

  expect(outcome.result).toBe(
    JSON.stringify({ value: null, simulation: false }),
  );
});

it("refuses a result that is too large", async () => {
  const service = new PicaStorageService(
    filesOf(async () => ({ ok: true, value: "x".repeat(1_100_000) })),
  );

  const outcome = await service.run(callOf("t1", "x"));

  expect(outcome.ok).toBe(false);
  expect(outcome.error).toBe("RESULT_TOO_LARGE");
});

it("uses the account facade when one is given", async () => {
  const stat = vi.fn(async () => ({ ok: true, value: {} }));
  const forAccount = vi.fn(() => filesOf(stat));
  const service = new PicaStorageService(
    filesOf(async () => {
      throw new Error("unused");
    }),
    forAccount,
  );

  await service.run(callOf("t1", "x"));

  expect(forAccount).toHaveBeenCalledWith("u1");
  expect(stat).toHaveBeenCalledWith("a");
});

it("reports a failure with its hint and details", async () => {
  const service = new PicaStorageService(
    filesOf(async () => failure("not_found")),
  );

  const outcome = await service.run(callOf("t1", "x"));

  expect(outcome.error).toBe("NOT_FOUND");
  expect(outcome.result).toContain("does not exist");
});

it("keeps the confirmation of another error code visible without token", async () => {
  const service = new PicaStorageService(
    filesOf(async () => failure("forbidden", { confirmation: confirmation() })),
  );

  const outcome = await service.run(callOf("t1", "x"));

  expect(outcome.error).toBe("FORBIDDEN");
  expect(outcome.result).not.toContain("secret-token");
  expect(outcome.result).toContain("trash");
});

it("reports a confirmation code without confirmation as a failure", async () => {
  const service = new PicaStorageService(
    filesOf(async () => failure("confirmation_required")),
  );

  const outcome = await service.run(callOf("t1", "x"));

  expect(outcome.error).toBe("CONFIRMATION_REQUIRED");
  expect(outcome.result).toContain("has to confirm");
});

it("asks for a confirmation and runs the approved call on the account facade", async () => {
  const asking = filesOf(async () =>
    failure("confirmation_required", { confirmation: confirmation() }),
  );
  const approving = vi.fn(async () => ({ ok: true, value: { done: true } }));
  const forAccount = vi
    .fn<(userId: string) => PicaStorageFiles>()
    .mockReturnValueOnce(asking)
    .mockReturnValueOnce(filesOf(approving));
  const service = new PicaStorageService(asking, forAccount);

  const asked = await service.run(callOf("t1", "ja"));

  expect(asked.error).toBe("CONFIRMATION_REQUIRED");
  expect(asked.result).not.toContain("secret-token");
  expect(asked.result).toContain('"hasChanged":false');

  const approved = await service.run(callOf("t2", "ja, bitte"));

  expect(approved.ok).toBe(true);
  expect(approving).toHaveBeenCalled();
});

it("passes the approved token to the writer", async () => {
  const seen: unknown[] = [];
  const files = doubleOf<PicaStorageFiles>({
    reader: {},
    writer: {
      trash: vi.fn(async (input: { confirmation: string | null }) => {
        seen.push(input.confirmation);
        return input.confirmation === null
          ? failure("confirmation_required", { confirmation: confirmation() })
          : { ok: true, value: { trashed: true } };
      }),
    },
    capabilities: vi.fn(),
    isSimulation: false,
  });
  const service = new PicaStorageService(files);
  const call = (turnId: string, message: string): PicaStorageCall => ({
    ...callOf(turnId, message),
    tool: "storage_trash",
  });

  await service.run(call("t1", "ja"));
  const approved = await service.run(call("t2", "ja"));

  expect(seen).toEqual([null, "secret-token"]);
  expect(approved.ok).toBe(true);
});

it("does not spend the token without an explicit reply", async () => {
  const seen: unknown[] = [];
  const files = doubleOf<PicaStorageFiles>({
    reader: {},
    writer: {
      trash: vi.fn(async (input: { confirmation: string | null }) => {
        seen.push(input.confirmation);
        return failure("confirmation_invalid", {
          confirmation: confirmation(),
        });
      }),
    },
    capabilities: vi.fn(),
    isSimulation: false,
  });
  const service = new PicaStorageService(files);
  const call = (turnId: string, message: string): PicaStorageCall => ({
    ...callOf(turnId, message),
    tool: "storage_trash",
  });

  const first = await service.run(call("t1", "ja"));
  await service.run(call("t2", "nein"));

  expect(first.result).toContain('"hasChanged":true');
  expect(seen).toEqual([null, null]);
});

it("does not remember a token for an already approved call", async () => {
  const seen: unknown[] = [];
  const files = doubleOf<PicaStorageFiles>({
    reader: {},
    writer: {
      trash: vi.fn(async (input: { confirmation: string | null }) => {
        seen.push(input.confirmation);
        return failure("confirmation_required", {
          confirmation: confirmation(),
        });
      }),
    },
    capabilities: vi.fn(),
    isSimulation: false,
  });
  const service = new PicaStorageService(files);
  const call = (turnId: string, message: string): PicaStorageCall => ({
    ...callOf(turnId, message),
    tool: "storage_trash",
  });

  await service.run(call("t1", "ja"));
  await service.run(call("t2", "ja"));
  await service.run(call("t2", "ja"));

  expect(seen).toEqual([null, "secret-token", null]);
});

it("drops an expired token", async () => {
  const seen: unknown[] = [];
  const files = doubleOf<PicaStorageFiles>({
    reader: {},
    writer: {
      trash: vi.fn(async (input: { confirmation: string | null }) => {
        seen.push(input.confirmation);
        return failure("confirmation_required", {
          confirmation: confirmation("2000-01-01T00:00:00.000Z"),
        });
      }),
    },
    capabilities: vi.fn(),
    isSimulation: false,
  });
  const service = new PicaStorageService(files);
  const call = (turnId: string, message: string): PicaStorageCall => ({
    ...callOf(turnId, message),
    tool: "storage_trash",
  });

  await service.run(call("t1", "ja"));
  await service.run(call("t2", "ja"));

  expect(seen).toEqual([null, null]);
});

it("purges expired tokens and evicts the oldest at the limit", async () => {
  const files = doubleOf<PicaStorageFiles>({
    reader: {},
    writer: {
      trash: vi.fn(async () =>
        failure("confirmation_required", { confirmation: confirmation() }),
      ),
    },
    capabilities: vi.fn(),
    isSimulation: false,
  });
  const service = new PicaStorageService(files);
  for (let index = 0; index < 1002; index += 1)
    await service.run({
      ...callOf("t1", "ja", `session-${String(index)}`),
      tool: "storage_trash",
    });

  const pending = doubleOf<{ pending: Map<string, unknown> }>(service).pending;
  expect(pending.size).toBe(1000);
});

it("purges an expired token when the next one is stored", async () => {
  let expiresAt = "2000-01-01T00:00:00.000Z";
  const files = doubleOf<PicaStorageFiles>({
    reader: {},
    writer: {
      trash: vi.fn(async () =>
        failure("confirmation_required", {
          confirmation: confirmation(expiresAt),
        }),
      ),
    },
    capabilities: vi.fn(),
    isSimulation: false,
  });
  const service = new PicaStorageService(files);
  const call = (sessionId: string): PicaStorageCall => ({
    ...callOf("t1", "ja", sessionId),
    tool: "storage_trash",
  });

  await service.run(call("s1"));
  expiresAt = FUTURE;
  await service.run(call("s2"));

  const pending = doubleOf<{ pending: Map<string, unknown> }>(service).pending;
  expect(pending.size).toBe(1);
});

interface ServiceInternals {
  pending: unknown;
  askConfirmation: (
    key: string,
    call: PicaStorageCall,
    error: { code: string },
  ) => unknown;
}

it("reports a failure when a confirmation request carries no confirmation", () => {
  const service = new PicaStorageService(
    filesOf(async () => ({ ok: true, value: {} })),
  );
  const internals = doubleOf<ServiceInternals>(service);

  expect(
    internals.askConfirmation("k", callOf("t1", "ja"), {
      code: "confirmation_required",
    }),
  ).toMatchObject({ ok: false, error: "CONFIRMATION_REQUIRED" });
});

it("tolerates a full token store that reports no oldest entry", async () => {
  const set = vi.fn();
  const files = doubleOf<PicaStorageFiles>({
    reader: {},
    writer: {
      trash: vi.fn(async () =>
        failure("confirmation_required", { confirmation: confirmation() }),
      ),
    },
    capabilities: vi.fn(),
    isSimulation: false,
  });
  const service = new PicaStorageService(files);
  const internals = doubleOf<ServiceInternals>(service);
  const real = internals.pending;
  internals.pending = {
    size: 1000,
    get: () => undefined,
    set,
    delete: vi.fn(),
    keys: () => ({ next: () => ({ done: true, value: undefined }) }),
    [Symbol.iterator]: () => [][Symbol.iterator](),
  };

  await service.run({ ...callOf("t1", "ja"), tool: "storage_trash" });

  expect(set).toHaveBeenCalled();
  expect(real).toBeInstanceOf(Map);
});
