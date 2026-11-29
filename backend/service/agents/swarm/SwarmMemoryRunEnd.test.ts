import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";
import { detectPlanRunTransitions } from "@/backend/service/agents/AgentPlanRunTransitions";

import { SwarmMemoryRunEnd } from "./SwarmMemoryRunEnd";

import type { AgentPlanRun } from "@/definition/AgentPlan";

vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (name: string, work: () => Promise<void>) =>
    work(),
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/backend/service/agents/AgentPlanRunTransitions", () => ({
  detectPlanRunTransitions: vi.fn(),
}));

const previous = { id: "run" } as unknown as AgentPlanRun;
const next = { id: "run" } as unknown as AgentPlanRun;

describe("SwarmMemoryRunEnd", () => {
  const discardUnkept = vi.fn<(runId: string) => Promise<void>>();

  beforeEach(() => {
    vi.clearAllMocks();
    discardUnkept.mockResolvedValue(undefined);
  });

  it.each(["succeeded", "cancelled"] as const)(
    "discards unkept memories when the run ends as %s",
    (ending) => {
      vi.mocked(detectPlanRunTransitions).mockReturnValue([
        { kind: "run_ended", ending, reason: null },
      ]);
      new SwarmMemoryRunEnd({ discardUnkept }).runChanged(previous, next);
      expect(discardUnkept).toHaveBeenCalledWith("run");
    },
  );

  it("keeps the memory of a resumable ending and of other transitions", () => {
    vi.mocked(detectPlanRunTransitions).mockReturnValue([
      { kind: "run_ended", ending: "failed", reason: "x" },
      { kind: "run_paused" },
    ]);
    new SwarmMemoryRunEnd({ discardUnkept }).runChanged(previous, next);
    expect(discardUnkept).not.toHaveBeenCalled();
  });

  it("logs a failing deletion", async () => {
    const failure = new Error("down");
    discardUnkept.mockRejectedValue(failure);
    vi.mocked(detectPlanRunTransitions).mockReturnValue([
      { kind: "run_ended", ending: "succeeded", reason: null },
    ]);
    new SwarmMemoryRunEnd({ discardUnkept }).runChanged(previous, next);
    await vi.waitFor(() =>
      expect(logCaughtError).toHaveBeenCalledWith("SwarmMemoryRunEnd", failure),
    );
  });
});
