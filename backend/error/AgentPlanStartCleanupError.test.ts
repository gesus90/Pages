import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanStartCleanupError } from "@/backend/error/AgentPlanStartCleanupError";

describe("AgentPlanStartCleanupError", () => {
  it("carries the unconfirmed run ids and the cleanup code", () => {
    const error = new AgentPlanStartCleanupError(["run-1", "run-2"]);

    expect(error).toBeInstanceOf(AgentError);
    expect(error.name).toBe("AgentPlanStartCleanupError");
    expect(error.runIds).toEqual(["run-1", "run-2"]);
  });
});
