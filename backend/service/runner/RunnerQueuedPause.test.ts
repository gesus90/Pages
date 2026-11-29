import { describe, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";

import { RunnerQueuedPause } from "./RunnerQueuedPause";

import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";
import type { RunnerReply } from "@/definition/RunnerProtocol";
import type { Mock } from "vitest";

function recordWith(job: Record<string, unknown>): RunnerRecord {
  return {
    state: { jobs: [job, { jobId: "other", status: "queued" }] },
  } as unknown as RunnerRecord;
}

type Checkpoint = (
  connectionId: string,
  state: RunnerRecord["state"],
) => Promise<void>;

interface Harness {
  readonly pause: RunnerQueuedPause;
  readonly checkpoint: Mock<Checkpoint>;
  readonly deliver: Mock<(connectionId: string, reply: RunnerReply) => void>;
}

function setup(record: RunnerRecord | null): Harness {
  const find = vi.fn().mockResolvedValue(record);
  const checkpoint = vi.fn<Checkpoint>().mockResolvedValue(undefined);
  const deliver = vi.fn<(connectionId: string, reply: RunnerReply) => void>();
  const pause = new RunnerQueuedPause(
    { find, checkpoint },
    new SerialQueue(),
    deliver,
  );
  return { pause, checkpoint, deliver };
}

const queued = { jobId: "job", status: "queued", plan: { planId: "p" } };

describe("RunnerQueuedPause", () => {
  it("persists the pause intent and delivers it", async () => {
    const { pause, checkpoint, deliver } = setup(recordWith(queued));
    await pause.request("c", "job");
    const state = checkpoint.mock.calls[0]?.[1];
    if (!state) throw new Error("expected a checkpoint");
    expect(state.jobs[0]?.pauseRequestedAt).toEqual(expect.any(String));
    expect(state.jobs[1]).toEqual({ jobId: "other", status: "queued" });
    expect(deliver).toHaveBeenCalledWith("c", {
      version: 1,
      type: "pause-queued",
      job: state.jobs[0],
    });
  });

  it("keeps an earlier pause timestamp", async () => {
    const { pause, checkpoint } = setup(
      recordWith({ ...queued, pauseRequestedAt: "earlier" }),
    );
    await pause.request("c", "job");
    expect(checkpoint.mock.calls[0]?.[1].jobs[0]?.pauseRequestedAt).toBe(
      "earlier",
    );
  });

  it.each([
    ["no record", null, "job"],
    ["unknown job", recordWith(queued), "missing"],
    ["no plan", recordWith({ jobId: "job", status: "queued" }), "job"],
    ["running", recordWith({ ...queued, status: "running" }), "job"],
    ["cancelled", recordWith({ ...queued, cancellation: {} }), "job"],
  ])("does nothing for %s", async (label, record, jobId) => {
    const { pause, checkpoint, deliver } = setup(record);
    await pause.request("c", jobId);
    expect(checkpoint).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });
});
