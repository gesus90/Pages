import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { emptyPlanSwarmMemory } from "@/definition/AgentPlanSwarmMemory";

import { AgentPlanSwarmMemoryService } from "./AgentPlanSwarmMemoryService";

import type { AgentPlanRun } from "@/definition/AgentPlan";

function service(steps: readonly { id: string; swarm?: unknown }[]): {
  readonly service: AgentPlanSwarmMemoryService;
  readonly view: ReturnType<typeof vi.fn>;
} {
  const view = vi.fn().mockResolvedValue(emptyPlanSwarmMemory());
  const run = { id: "run", steps } as unknown as AgentPlanRun;
  return {
    view,
    service: new AgentPlanSwarmMemoryService({
      runs: { run: vi.fn().mockResolvedValue(run) },
      memories: { view },
    }),
  };
}

describe("AgentPlanSwarmMemoryService", () => {
  it("views the memory of a swarm step", async () => {
    const { service: subject, view } = service([{ id: "s", swarm: {} }]);
    await expect(subject.view("user", "run", "s")).resolves.toEqual(
      emptyPlanSwarmMemory(),
    );
    expect(view).toHaveBeenCalledWith({ runId: "run", nodeId: "s" });
  });

  it.each([[[]], [[{ id: "s" }]]])(
    "refuses a step that is no swarm step",
    async (steps) => {
      await expect(
        service(steps).service.view("user", "run", "s"),
      ).rejects.toBeInstanceOf(AgentError);
    },
  );

  it("exports SWARM.md and SWARM-LOG.md", async () => {
    const { service: subject } = service([{ id: "s", swarm: {} }]);
    const request = { runId: "run", stepId: "s" } as const;
    const markdown = await subject.export("user", {
      ...request,
      fileName: "SWARM.md",
    });
    const log = await subject.export("user", {
      ...request,
      fileName: "SWARM-LOG.md",
    });
    expect(markdown.content).toContain("# Swarm memory\n");
    expect(log.content).toContain("# Swarm memory log");
    expect(log.fileName).toBe("SWARM-LOG.md");
  });
});
