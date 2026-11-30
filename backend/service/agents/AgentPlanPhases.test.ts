import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { AgentPlanPhases } from "./AgentPlanPhases";

function loose(value: unknown): never {
  return value as never;
}

function status(
  key: string,
  position: number,
  projectId: string | null,
  name = key,
): object {
  return { key, name, position, projectId, isDone: key === "done" };
}

function phasesWith(
  actor: object | null,
  statuses: readonly object[],
): AgentPlanPhases {
  return new AgentPlanPhases(
    loose({ findAllStatuses: vi.fn().mockResolvedValue(statuses) }),
    loose({ getById: vi.fn().mockResolvedValue(actor) }),
  );
}

describe("AgentPlanPhases", () => {
  it("refuses an unknown or inactive person", async () => {
    await expect(phasesWith(null, []).list("u", "p")).rejects.toBeInstanceOf(
      AgentError,
    );
    await expect(
      phasesWith({ isActive: false }, []).list("u", "p"),
    ).rejects.toBeInstanceOf(AgentError);
  });

  it("lists shared and own statuses once in board order", async () => {
    const phases = phasesWith({ isActive: true }, [
      status("done", 3, null),
      status("other", 1, "p2"),
      status("todo", 2, "p"),
      status("todo", 4, null, "Duplicate"),
      status("open", 0, null),
    ]);

    expect(await phases.list("u", "p")).toEqual([
      { key: "open", name: "open", isDone: false },
      { key: "todo", name: "todo", isDone: false },
      { key: "done", name: "done", isDone: true },
    ]);
  });
});
