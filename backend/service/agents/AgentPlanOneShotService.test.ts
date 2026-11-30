import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import { ONE_SHOT_DELETION_DELAY_MS } from "@/definition/AgentPlanOneShot";

import { AgentPlanOneShotService } from "./AgentPlanOneShotService";

import type { Mock } from "vitest";
import type { OneShotPlanCandidate } from "@/backend/database/repositories/agent/AgentPlanOneShotRepository";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

const now = new Date("2026-01-01T12:00:00.000Z");
const past = "2026-01-01T11:00:00.000Z";

function candidate(
  overrides: Partial<OneShotPlanCandidate> = {},
): OneShotPlanCandidate {
  return double({
    isOneShot: true,
    deletionAt: past,
    hasActiveRun: false,
    latestRunStatus: "succeeded",
    ...overrides,
  });
}

interface Fixture {
  readonly service: AgentPlanOneShotService;
  readonly repository: Record<string, Mock>;
  readonly purgeRuns: Mock;
}

function fixture(
  plan: OneShotPlanCandidate | null,
  options: { hooks?: never[]; purged?: boolean; outcome?: string } = {},
): Fixture {
  const repository = {
    schedule: vi.fn(async () => true),
    cancel: vi.fn(async () => {}),
    listDue: vi.fn(async () => ["a", "b"]),
    findCandidate: vi.fn(async () => plan),
    deletePlan: vi.fn(async () => options.outcome ?? "deleted"),
  };
  const purgeRuns = vi.fn(async () => options.purged ?? true);
  const service = new AgentPlanOneShotService({
    repository: repository as never,
    purgeRuns,
    now: () => now,
    hooks: options.hooks,
  });
  return { service, repository, purgeRuns };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AgentPlanOneShotService scheduling", () => {
  it("sets the deadline after the delay", async () => {
    const { service, repository } = fixture(null);

    expect(await service.scheduleAfterSuccess("plan")).toBe(true);
    expect(repository.schedule).toHaveBeenCalledWith(
      "plan",
      new Date(now.getTime() + ONE_SHOT_DELETION_DELAY_MS).toISOString(),
    );
  });

  it("cancels a deadline", async () => {
    const { service, repository } = fixture(null);

    await service.cancel("plan");

    expect(repository.cancel).toHaveBeenCalledWith("plan");
  });
});

describe("AgentPlanOneShotService deletion", () => {
  it("deletes every due plan that is gone", async () => {
    const { service, repository } = fixture(candidate());

    expect(await service.deleteDue()).toEqual(["a", "b"]);
    expect(repository.listDue).toHaveBeenCalledWith(now.toISOString());
    expect(logEvent).toHaveBeenCalledTimes(2);
  });

  it("lists only the plans that were deleted", async () => {
    const { service } = fixture(null);

    expect(await service.deleteDue()).toEqual([]);
  });

  it("finds no plan", async () => {
    expect(await fixture(null).service.deleteIfDue("p")).toBe("not_due");
  });

  it("keeps a plan that is no one-time plan or has no deadline", async () => {
    expect(
      await fixture(candidate({ isOneShot: false })).service.deleteIfDue("p"),
    ).toBe("kept");
    expect(
      await fixture(candidate({ deletionAt: null })).service.deleteIfDue("p"),
    ).toBe("kept");
  });

  it("waits for a deadline in the future", async () => {
    const future = "2026-01-01T13:00:00.000Z";

    expect(
      await fixture(candidate({ deletionAt: future })).service.deleteIfDue("p"),
    ).toBe("not_due");
  });

  it("keeps and cancels a plan with an active or unsuccessful run", async () => {
    for (const overrides of [
      { hasActiveRun: true },
      { latestRunStatus: "failed" as const },
    ]) {
      const { service, repository } = fixture(candidate(overrides));

      expect(await service.deleteIfDue("p")).toBe("kept");
      expect(repository.cancel).toHaveBeenCalledWith("p");
    }
  });

  it("runs the hooks before the deletion", async () => {
    const hook = { beforeDelete: vi.fn(async () => {}) };
    const plan = candidate();
    const { service } = fixture(plan, { hooks: [hook] as never });

    expect(await service.deleteIfDue("p")).toBe("deleted");
    expect(hook.beforeDelete).toHaveBeenCalledWith(plan);
  });

  it("waits while the runs are not settled", async () => {
    const { service, repository } = fixture(candidate(), { purged: false });

    expect(await service.deleteIfDue("p")).toBe("waiting");
    expect(repository.deletePlan).not.toHaveBeenCalled();
  });

  it("cancels when the repository found the plan not due", async () => {
    const { service, repository } = fixture(candidate(), {
      outcome: "not_due",
    });

    expect(await service.deleteIfDue("p")).toBe("kept");
    expect(repository.cancel).toHaveBeenCalledWith("p");
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("keeps a plan the repository kept", async () => {
    const { service, repository } = fixture(candidate(), { outcome: "kept" });

    expect(await service.deleteIfDue("p")).toBe("kept");
    expect(repository.cancel).not.toHaveBeenCalled();
  });

  it("logs a failure and reports it", async () => {
    const { service, repository } = fixture(candidate());
    const error = new Error("db");
    repository.findCandidate.mockRejectedValue(error);

    expect(await service.deleteIfDue("p")).toBe("failed");
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanOneShotService",
      error,
    );
  });
});
