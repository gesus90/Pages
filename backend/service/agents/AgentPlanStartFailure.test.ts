import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logDiagnostic } from "@/backend/logging/Logger";

import { requestCancellation } from "./AgentPlanRunState";
import {
  failedPlanStart,
  settleFailedPlanStart,
} from "./AgentPlanStartFailure";

import type * as RunState from "./AgentPlanRunState";
import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { ActivePlanRun } from "./AgentPlanRunState";
import type { PlanStartFailureContext } from "./AgentPlanStartFailure";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

vi.mock("./AgentPlanRunState", async (importOriginal) => ({
  ...(await importOriginal<typeof RunState>()),
  requestCancellation: vi.fn(),
}));

function runOf(parts: object): AgentPlanRun {
  return {
    id: "run",
    status: "running",
    steps: [],
    ...parts,
  } as unknown as AgentPlanRun;
}

describe("failedPlanStart", () => {
  it("cancels unstarted steps and open loops of a rejected start", () => {
    const run = runOf({
      endedAt: "2026-01-01T00:00:00.000Z",
      steps: [
        { id: "a", status: "waiting", isBlocked: true },
        { id: "b", status: "paused" },
        { id: "c", status: "succeeded" },
      ],
      loops: [
        {
          id: "open",
          status: "running",
          iterations: [
            {
              status: "waiting",
              nodes: [
                { id: "n1", status: "waiting" },
                { id: "n2", status: "succeeded" },
              ],
            },
            { status: "succeeded", nodes: [] },
          ],
        },
        { id: "done", status: "succeeded", iterations: [] },
      ],
    });
    const failed = failedPlanStart(run, "code");
    expect(failed).toMatchObject({
      status: "failed",
      startError: "code",
      endedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(failed.steps.map((step) => step.status)).toEqual([
      "cancelled",
      "cancelled",
      "succeeded",
    ]);
    const [open, done] = failed.loops ?? [];
    expect(open).toMatchObject({ status: "cancelled", error: "code" });
    expect(open?.iterations[0]?.nodes.map((node) => node.status)).toEqual([
      "cancelled",
      "succeeded",
    ]);
    expect(open?.iterations[1]?.status).toBe("succeeded");
    expect(done).toBe(run.loops?.[1]);
  });

  it("stamps the end and omits loops of a run without any", () => {
    const failed = failedPlanStart(runOf({}), "code");
    expect(failed.endedAt).toBeTypeOf("string");
    expect(failed).not.toHaveProperty("loops");
  });
});

function contextOf(
  active: Partial<ActivePlanRun> | null,
  update = vi.fn().mockResolvedValue(undefined),
): PlanStartFailureContext & { update: ReturnType<typeof vi.fn> } {
  const map = new Map<string, ActivePlanRun>();
  if (active)
    map.set("run", {
      view: runOf({}),
      controllers: new Map(),
      executions: new Set(),
      ...active,
    } as unknown as ActivePlanRun);
  return {
    active: map,
    dependencies: { runs: { update } },
    pump: vi.fn().mockResolvedValue(undefined),
    update,
  } as unknown as PlanStartFailureContext & {
    update: ReturnType<typeof vi.fn>;
  };
}

describe("settleFailedPlanStart", () => {
  beforeEach(() => {
    vi.mocked(requestCancellation).mockReset();
    vi.mocked(logCaughtError).mockReset();
    vi.mocked(logDiagnostic).mockReset();
  });

  it("ignores an unknown run", async () => {
    const context = contextOf(null);
    await settleFailedPlanStart("run", context);
    expect(requestCancellation).not.toHaveBeenCalled();
  });

  it("waits for executions and lets the pump finalize a started run", async () => {
    const controller = new AbortController();
    const context = contextOf({
      controllers: new Map([["a", controller]]),
      executions: new Set([Promise.resolve()]),
    });
    await settleFailedPlanStart("run", context);
    expect(controller.signal.aborted).toBe(true);
    expect(context.pump).toHaveBeenCalledOnce();
    expect(context.update).not.toHaveBeenCalled();
  });

  it("treats stored sessions like executions and logs a failing pump", async () => {
    const context = contextOf({
      view: runOf({ steps: [{ id: "a", status: "running", session: {} }] }),
    });
    vi.mocked(context.pump).mockRejectedValue(new Error("pump"));
    await settleFailedPlanStart("run", context);
    expect(logCaughtError).toHaveBeenCalledOnce();
    expect(logDiagnostic).toHaveBeenCalledOnce();
  });

  it("ends a run without started work and persists it", async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const context = contextOf({
      releaseDefinition: release,
      view: runOf({ steps: [{ id: "a", status: "waiting" }] }),
    });
    await settleFailedPlanStart("run", context);
    expect(release).toHaveBeenCalledOnce();
    expect(context.active.has("run")).toBe(false);
    const saved = context.update.mock.calls[0]?.[0] as AgentPlanRun;
    expect(saved.status).toBe("failed");
    expect(saved.steps[0]).toMatchObject({
      status: "cancelled",
      cancellation: "not_started",
    });
  });

  it("works without a definition release and logs a persistence failure", async () => {
    const context = contextOf(
      {},
      vi.fn().mockRejectedValue(new Error("write")),
    );
    await settleFailedPlanStart("run", context);
    expect(logCaughtError).toHaveBeenCalledOnce();
    expect(logDiagnostic).toHaveBeenCalledOnce();
  });
});
