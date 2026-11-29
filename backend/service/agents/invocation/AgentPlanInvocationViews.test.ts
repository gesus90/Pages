import { describe, expect, it, vi } from "vitest";

import { withInvocationViews } from "./AgentPlanInvocationViews";

function create(
  options: {
    record?: object | null;
    runs?: Record<string, object | null>;
    access?: () => Promise<object>;
    noInvocations?: boolean;
  } = {},
): never {
  const runs = options.runs ?? {
    t: { id: "t", planId: "p", userId: "me", status: "running" },
  };
  return stub<never>({
    invocations: options.noInvocations
      ? undefined
      : { find: vi.fn().mockResolvedValue(options.record ?? null) },
    runs: { find: vi.fn((id: string) => Promise.resolve(runs[id] ?? null)) },
    access: {
      require: vi.fn(options.access ?? (() => Promise.resolve({}))),
    },
  });
}

const jump = {
  invocationId: "i1",
  state: "pending",
  targetRunId: "old",
  targetStatus: "old",
};
const run = (steps: object[], invocation?: object): never =>
  stub<never>({ id: "r", steps, ...(invocation ? { invocation } : {}) });

describe("withInvocationViews (1)", () => {
  it("removes values handed between plans and keeps plain steps", async () => {
    const result = await withInvocationViews(
      create(),
      "me",
      run([{ id: "s", jumpOutputs: { a: 1 }, returned: { b: 2 } }]),
    );

    expect(result.steps[0]).toEqual({
      id: "s",
      jumpOutputs: undefined,
      returned: undefined,
    });
  });

  it("shows the live state of a call with a followable target", async () => {
    const record = {
      state: "signalled",
      targetRunId: "t",
      targetStatus: "x",
      start: "done",
      deadlineAt: "d",
      handover: "h",
      failureReason: "why",
    };

    const result = await withInvocationViews(
      create({ record }),
      "me",
      run([{ id: "s", jump }]),
    );

    expect(result.steps[0]?.jump).toMatchObject({
      state: "signalled",
      targetRunId: "t",
      targetStatus: "running",
      deadlineAt: "d",
      handover: "h",
      hasSignal: true,
      reason: "why",
    });
  });

  it("falls back to the recorded status, a queued start or the jump's own", async () => {
    const base = {
      state: "pending",
      targetRunId: null,
      deadlineAt: null,
      handover: null,
      failureReason: null,
    };

    const recorded = await withInvocationViews(
      create({ record: { ...base, targetStatus: "failed", start: "done" } }),
      "me",
      run([{ id: "s", jump }]),
    );
    const pending = await withInvocationViews(
      create({ record: { ...base, targetStatus: null, start: "pending" } }),
      "me",
      run([{ id: "s", jump }]),
    );
    const own = await withInvocationViews(
      create({ record: { ...base, targetStatus: null, start: "done" } }),
      "me",
      run([{ id: "s", jump }]),
    );

    expect(recorded.steps[0]?.jump).toMatchObject({
      targetStatus: "failed",
      hasSignal: false,
    });
    expect(pending.steps[0]?.jump?.targetStatus).toBe("queued");
    expect(own.steps[0]?.jump?.targetStatus).toBe("old");
  });
});

describe("withInvocationViews (2)", () => {
  it("hides the link to a run the reader may not open", async () => {
    const record = {
      state: "pending",
      targetRunId: "t",
      targetStatus: "failed",
      start: "done",
    };
    const dependencies = create({
      record,
      runs: { t: { id: "t", planId: "p", userId: "other" } },
    });

    const result = await withInvocationViews(
      dependencies,
      "me",
      run([{ id: "s", jump }]),
    );

    expect(result.steps[0]?.jump).toMatchObject({
      targetRunId: null,
      targetStatus: "failed",
    });
  });

  it("clears the target of a call the register no longer knows", async () => {
    const result = await withInvocationViews(
      create({ noInvocations: true }),
      "me",
      run([{ id: "s", jump }]),
    );

    expect(result.steps[0]?.jump?.targetRunId).toBeNull();
  });

  it("lets plan readers and administrators follow a run", async () => {
    const runs = { t: { id: "t", planId: "p", userId: "other" } };
    const record = {
      state: "pending",
      targetRunId: "t",
      targetStatus: null,
      start: "done",
    };

    const reader = await withInvocationViews(
      create({
        record,
        runs,
        access: () => Promise.resolve({ rights: { canReadAllRuns: true } }),
      }),
      "me",
      run([{ id: "s", jump }]),
    );
    const administrator = await withInvocationViews(
      create({
        record,
        runs,
        access: () => Promise.resolve({ rights: { isAdministrator: true } }),
      }),
      "me",
      run([{ id: "s", jump }]),
    );

    expect(reader.steps[0]?.jump?.targetRunId).toBe("t");
    expect(administrator.steps[0]?.jump?.targetRunId).toBe("t");
  });

  it("does not follow when the access check fails", async () => {
    const record = {
      state: "pending",
      targetRunId: "t",
      targetStatus: null,
      start: "done",
    };

    const result = await withInvocationViews(
      create({ record, access: () => Promise.reject(new Error("denied")) }),
      "me",
      run([{ id: "s", jump }]),
    );

    expect(result.steps[0]?.jump?.targetRunId).toBeNull();
  });
});

describe("withInvocationViews (3)", () => {
  it("keeps the link to the calling run only for a reader who may open it", async () => {
    const invocation = { sourceRunId: "t" };

    const allowed = await withInvocationViews(
      create(),
      "me",
      run([], invocation),
    );
    const denied = await withInvocationViews(
      create({ runs: {} }),
      "me",
      run([], invocation),
    );
    const none = await withInvocationViews(create(), "me", run([]));

    expect(allowed.invocation).toBe(invocation);
    expect(denied.invocation).toBeUndefined();
    expect(none.invocation).toBeUndefined();
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
