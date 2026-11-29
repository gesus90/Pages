import { describe, expect, it, vi } from "vitest";

import { isOriginalRemoteJob } from "@/backend/service/agents/AgentPlanRemoteCancellation";

import { auditTarget, canRestoreRemoteJob } from "./RunnerPagesAccessHelpers";

import type { AgentPlanRun } from "@/definition/AgentPlan";

vi.mock("@/backend/service/agents/AgentPlanRemoteCancellation", () => ({
  isOriginalRemoteJob: vi.fn(),
}));

type Job = Parameters<typeof canRestoreRemoteJob>[2];

const run = {} as unknown as AgentPlanRun;
const step = {} as unknown as AgentPlanRun["steps"][number];

function job(overrides: Record<string, unknown>): Job {
  return { status: "running", ...overrides } as unknown as Job;
}

describe("auditTarget", () => {
  it("accepts uuids and ticket keys in priority order", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    expect(auditTarget({ ticketId: "PAG-12", pageId: uuid })).toBe("PAG-12");
    expect(auditTarget({ pageId: uuid })).toBe(uuid);
    expect(auditTarget({ projectId: uuid })).toBe(uuid);
  });

  it("rejects missing, non-string and malformed targets", () => {
    expect(auditTarget({})).toBeNull();
    expect(auditTarget({ ticketId: 5 })).toBeNull();
    expect(auditTarget({ ticketId: "not a ticket" })).toBeNull();
  });
});

describe("canRestoreRemoteJob", () => {
  it("restores an original, running, uncancelled job", () => {
    vi.mocked(isOriginalRemoteJob).mockReturnValue(true);
    expect(canRestoreRemoteJob(run, step, job({}))).toBe(true);
  });

  it("refuses foreign, cancelled and finished jobs", () => {
    vi.mocked(isOriginalRemoteJob).mockReturnValue(false);
    expect(canRestoreRemoteJob(run, step, job({}))).toBe(false);
    vi.mocked(isOriginalRemoteJob).mockReturnValue(true);
    expect(canRestoreRemoteJob(run, step, job({ cancellation: {} }))).toBe(
      false,
    );
    expect(canRestoreRemoteJob(run, step, job({ status: "failed" }))).toBe(
      false,
    );
  });
});
