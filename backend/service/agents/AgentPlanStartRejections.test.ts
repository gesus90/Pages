import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";
import { AgentPlanWorkspaceConflictError } from "@/backend/error/AgentPlanWorkspaceConflictError";
import { AgentPlanWorkspaceReservationError } from "@/backend/error/AgentPlanWorkspaceReservationError";

import { executePlanStart } from "./AgentPlanStartRejections";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "./AgentPlanSnapshot";

const reservedWorkspaceConflict = vi.hoisted(() => vi.fn());
vi.mock("./AgentPlanWorkspaceConflict", () => ({ reservedWorkspaceConflict }));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const snapshot = { plan: {} } as unknown as AgentPlanSnapshot;
const run = { id: "run" } as unknown as AgentPlanRun;
const journal = vi.fn();
const identity = {
  userId: "user",
  planId: "plan",
  planRevision: 3,
  action: "play" as const,
  journal,
};

function conflictOf(...kinds: string[]): object {
  return {
    kind: "other",
    targets: kinds.map((kind) => ({ kind })),
  };
}

interface Recorder {
  readonly append: ReturnType<
    typeof vi.fn<(...args: [string, string, object, unknown]) => Promise<void>>
  >;
}

interface Recorded {
  readonly issues?: readonly unknown[];
  readonly issueDetailsFiltered?: boolean;
  readonly reservation?: string;
  readonly conflict?: unknown;
}

function recorderOf(): Recorder {
  return { append: vi.fn(() => Promise.resolve()) };
}

function recordedOf(recorder: Recorder): Recorded {
  return recorder.append.mock.calls[0][2];
}

async function failingStart(
  startRejections: Recorder | undefined,
  error: unknown,
  phase: "prepare" | "start",
  action: "play" | "save_and_play" = "play",
): Promise<unknown> {
  const prepare = (): Promise<AgentPlanSnapshot> =>
    phase === "prepare" ? Promise.reject(error) : Promise.resolve(snapshot);
  const start = (): Promise<AgentPlanRun> =>
    phase === "start" ? Promise.reject(error) : Promise.resolve(run);
  return executePlanStart(
    { startRejections },
    { ...identity, action },
    prepare,
    start,
  ).catch((caught: unknown) => caught);
}

beforeEach(() => {
  reservedWorkspaceConflict.mockReset();
});

describe("executePlanStart", () => {
  it("returns the started run", async () => {
    await expect(
      executePlanStart(
        {},
        identity,
        () => Promise.resolve(snapshot),
        () => Promise.resolve(run),
      ),
    ).resolves.toBe(run);
  });

  it("rethrows without a recorder, for a foreign error and an unrelated refusal", async () => {
    const error = new Error("x");
    expect(await failingStart(undefined, error, "prepare")).toBe(error);
    const recorder = recorderOf();
    expect(await failingStart(recorder, error, "prepare")).toBe(error);
    const unrelated = new AgentError("forbidden");
    expect(await failingStart(recorder, unrelated, "start")).toBe(unrelated);
    expect(recorder.append).not.toHaveBeenCalled();
  });

  it("records a refusal during preparation with its issues", async () => {
    const recorder = recorderOf();
    const issues = [
      { nodeId: "n", port: "p", reason: "missing" },
      { nodeId: "m", port: "q", reason: "x", asset: "a" },
    ];
    const error = new AgentPlanValidationError(issues as never);
    expect(await failingStart(recorder, error, "prepare")).toBe(error);
    const record = recordedOf(recorder);
    expect(record).toMatchObject({
      action: "play",
      isSavedRevision: true,
      issueDetailsFiltered: true,
      reservation: "not_requested",
      targetResolution: "unknown",
      conflict: null,
    });
    expect(record.issues).toHaveLength(2);
    expect(recorder.append.mock.calls[0][3]).toBe(journal);
  });

  it("does not filter issue details of a small plain list", async () => {
    const recorder = recorderOf();
    const error = new AgentPlanValidationError([
      { nodeId: "n", port: "p", reason: "missing" },
    ] as never);
    await failingStart(recorder, error, "prepare", "save_and_play");
    expect(recordedOf(recorder)).toMatchObject({
      issueDetailsFiltered: false,
      isSavedRevision: false,
    });
  });

  it("filters a list of more than fifty issues", async () => {
    const recorder = recorderOf();
    const issues = Array.from({ length: 51 }, () => ({
      nodeId: "n",
      port: "p",
      reason: "r",
    }));
    await failingStart(
      recorder,
      new AgentPlanValidationError(issues as never),
      "prepare",
    );
    const record = recordedOf(recorder);
    expect(record.issues).toHaveLength(50);
    expect(record.issueDetailsFiltered).toBe(true);
  });
});

describe("executePlanStart workspace refusals", () => {
  it.each([
    [["local", "remote"], "mixed"],
    [["local"], "local_resolved"],
    [["remote"], "remote_registered"],
    [[], "unknown"],
  ])("resolves the targets %j as %s", async (kinds, expected) => {
    const recorder = recorderOf();
    const error = new AgentPlanWorkspaceConflictError(
      conflictOf(...kinds) as never,
    );
    await failingStart(recorder, error, "start");
    expect(recordedOf(recorder)).toMatchObject({
      targetResolution: expected,
      reservation: "unknown",
    });
  });

  it("does not request a reservation for parallel writers", async () => {
    const recorder = recorderOf();
    const parallel: object = { kind: "parallel_writers", targets: [] };
    const error = new AgentPlanWorkspaceConflictError(parallel as never);
    await failingStart(recorder, error, "start");
    expect(recordedOf(recorder).reservation).toBe("not_requested");
  });

  it("marks a held reservation and resolves its conflict", async () => {
    const recorder = recorderOf();
    reservedWorkspaceConflict.mockReturnValue(conflictOf("local"));
    await failingStart(
      recorder,
      new AgentPlanWorkspaceReservationError("ws"),
      "start",
    );
    expect(reservedWorkspaceConflict).toHaveBeenCalledWith(snapshot, "ws");
    expect(recordedOf(recorder)).toMatchObject({
      reservation: "held",
      targetResolution: "local_resolved",
    });
  });

  it("records a held reservation of a refused preparation without a snapshot", async () => {
    const recorder = recorderOf();
    await failingStart(
      recorder,
      new AgentPlanWorkspaceReservationError("ws"),
      "prepare",
    );
    expect(reservedWorkspaceConflict).not.toHaveBeenCalled();
    expect(recordedOf(recorder).conflict).toBeNull();
  });

  it("reports a recorder failure explicitly", async () => {
    const recorder: Recorder = {
      append: vi.fn(() => Promise.reject(new Error("db"))),
    };
    const result = await failingStart(
      recorder,
      new AgentError("plan_invalid"),
      "prepare",
    );
    expect(result).toMatchObject({
      code: "plan_start_rejection_record_failed",
    });
  });
});
