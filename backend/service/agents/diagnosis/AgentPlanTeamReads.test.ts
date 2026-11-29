import { describe, expect, it, vi } from "vitest";

import { createAgentRunDiagnosisStores } from "./AgentRunDiagnosisStores";
import { AgentPlanTeamReads } from "./AgentPlanTeamReads";
import { AgentPlanTeamRuns } from "./AgentPlanTeamRuns";

import type { Database } from "@/backend/database/Database";

describe("AgentPlanTeamReads", () => {
  it("has no diagnosis without tables and reads through the team reader", async () => {
    const reads = new AgentPlanTeamReads(
      stub<never>({
        access: { require: vi.fn().mockRejectedValue(new Error("no")) },
        runs: {},
      }),
    );

    expect(reads.diagnosis).toBeNull();
    expect(reads.teamRuns).toBeInstanceOf(AgentPlanTeamRuns);
    await expect(reads.readableRun("u", "r")).rejects.toBeDefined();
  });

  it("offers the diagnosis with tables and the given starter directory", async () => {
    const displayName = vi.fn().mockResolvedValue("Name");
    const reads = new AgentPlanTeamReads(
      stub<never>({
        starters: { displayName },
        diagnosisStores: createAgentRunDiagnosisStores(stub<Database>({})),
      }),
    );

    expect(reads.diagnosis).not.toBeNull();
    await expect(reads.teamRuns.starters(["u"])).resolves.toEqual(
      new Map([["u", { id: "u", displayName: "Name" }]]),
    );
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
