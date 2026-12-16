import { describe, expect, it, vi } from "vitest";

import { AgentPlanCommandOperations } from "./AgentPlanCommandOperations";

type Dependencies = ConstructorParameters<typeof AgentPlanCommandOperations>[0];

function stub<T>(value: unknown): T {
  return value as T;
}

describe("AgentPlanCommandOperations.isRecorded", () => {
  it("tells whether the account ran a command under the identifier", async () => {
    const transaction = vi
      .fn()
      .mockResolvedValueOnce({ operation: "plans.play" })
      .mockResolvedValueOnce(null);
    const operations = new AgentPlanCommandOperations(
      stub<Dependencies>({ database: { transaction } }),
    );

    expect(await operations.isRecorded("user", "known")).toBe(true);
    expect(await operations.isRecorded("user", "new")).toBe(false);
  });
});
