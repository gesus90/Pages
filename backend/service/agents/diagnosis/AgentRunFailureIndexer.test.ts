import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import {
  AgentRunFailureIndexer,
  buildFailureIndexEntry,
  indexRunFailures,
} from "./AgentRunFailureIndexer";

import type {
  AgentRunFailureRepository,
  RunToIndex,
} from "@/backend/database/repositories/diagnosis/AgentRunFailureRepository";

function stored(run: object | null): RunToIndex {
  return stub<never>({
    runId: "r",
    revision: 3,
    planId: "p",
    projectId: "pr",
    startedById: "u",
    run,
  });
}

const failedStep = {
  id: "s",
  name: "Step",
  status: "failed",
  error: "plan_cycle",
  script: { endedAt: "2024-01-01T00:05:00.000Z" },
};

describe("buildFailureIndexEntry", () => {
  it("classifies a failed run", () => {
    const entry = buildFailureIndexEntry(
      stored({
        planName: "Plan",
        status: "failed",
        startedAt: "2024-01-01T00:00:00.000Z",
        endedAt: "2024-01-01T00:09:00.000Z",
        steps: [failedStep],
      }),
    );

    expect(entry).toMatchObject({
      runId: "r",
      planName: "Plan",
      endedAt: "2024-01-01T00:09:00.000Z",
      failedStepId: "s",
      errorClass: "plan_invalid",
      errorCode: "plan_cycle",
    });
    expect(entry.failures).toEqual([
      {
        stepId: "s",
        stepLabel: "Step",
        loopId: null,
        iteration: null,
        attemptId: null,
        errorClass: "plan_invalid",
        errorCode: "plan_cycle",
        occurredAt: "2024-01-01T00:05:00.000Z",
      },
    ]);
  });

  it("keeps a damaged record without failures", () => {
    expect(buildFailureIndexEntry(stored(null))).toMatchObject({
      planName: "p",
      endedAt: null,
      failedStepId: null,
      errorClass: null,
      errorCode: null,
      failures: [],
    });
  });

  it("has no end for an active run", () => {
    const entry = buildFailureIndexEntry(
      stored({ status: "running", steps: [], endedAt: "x" }),
    );

    expect(entry.endedAt).toBeNull();
  });

  it("takes the latest step end of an ended run without its own end", () => {
    const entry = buildFailureIndexEntry(
      stored({
        status: "done",
        steps: [
          { id: "a", status: "succeeded", script: { endedAt: "2024-01-01" } },
          { id: "b", status: "succeeded", session: { endedAt: "2024-02-01" } },
          { id: "c", status: "succeeded" },
        ],
      }),
    );

    expect(entry.endedAt).toBe("2024-02-01");
    expect(
      buildFailureIndexEntry(
        stored({ status: "done", steps: [{ id: "c", status: "succeeded" }] }),
      ).endedAt,
    ).toBeNull();
  });
});

describe("indexRunFailures", () => {
  it("replaces the entry of a stored run", async () => {
    const failures = {
      load: vi.fn().mockResolvedValue(stored(null)),
      replace: vi.fn().mockResolvedValue(undefined),
    };

    await indexRunFailures(failures, "r");

    expect(failures.replace).toHaveBeenCalledOnce();
  });

  it("ignores a missing run", async () => {
    const failures = {
      load: vi.fn().mockResolvedValue(null),
      replace: vi.fn(),
    };

    await indexRunFailures(failures, "r");

    expect(failures.replace).not.toHaveBeenCalled();
  });
});

describe("AgentRunFailureIndexer", () => {
  interface Setup {
    readonly indexer: AgentRunFailureIndexer;
    readonly failures: {
      readonly pending: Mock;
      readonly load: Mock;
      readonly replace: Mock;
    };
  }

  function create(pending: readonly (readonly string[])[]): Setup {
    const queue = [...pending];
    const failures = {
      pending: vi.fn(() => Promise.resolve(queue.shift() ?? [])),
      load: vi.fn().mockResolvedValue(null),
      replace: vi.fn(),
    };
    const settings = {
      read: vi.fn().mockResolvedValue({ logRetentionDays: 1 }),
    };
    const indexer = new AgentRunFailureIndexer(
      failures as unknown as AgentRunFailureRepository,
      settings,
      () => Date.parse("2024-01-03T00:00:00.000Z"),
    );
    return { indexer, failures };
  }

  it("indexes the pending runs inside the retention window", async () => {
    const { indexer, failures } = create([["a", "b"]]);

    await indexer.refresh();

    expect(failures.pending).toHaveBeenCalledWith(
      "2024-01-02T00:00:00.000Z",
      100,
    );
    expect(failures.load).toHaveBeenCalledTimes(2);
  });

  it("continues while full batches arrive, up to a limit", async () => {
    const full = Array.from({ length: 100 }, (_, index) => String(index));
    const { indexer, failures } = create([full, full, ["z"]]);

    await indexer.refresh();

    expect(failures.pending).toHaveBeenCalledTimes(3);
  });

  it("stops after the maximum number of batches", async () => {
    const full = Array.from({ length: 100 }, (_, index) => String(index));
    const { indexer, failures } = create(
      Array.from({ length: 25 }, () => full),
    );

    await indexer.refresh();

    expect(failures.pending).toHaveBeenCalledTimes(20);
  });

  it("shares one pass between overlapping calls", async () => {
    const { indexer, failures } = create([[]]);

    await Promise.all([indexer.refresh(), indexer.refresh()]);
    await indexer.refresh();

    expect(failures.pending).toHaveBeenCalledTimes(2);
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
