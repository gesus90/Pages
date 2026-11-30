import { describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import { planPauseGate } from "./AgentPlanPauseGate";
import { waitForTurn } from "./AgentPlanTurn";
import {
  controlledPlanSessionTurn,
  planStepProgress,
} from "./AgentPlanTurnControl";

import type { Mock } from "vitest";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { PlanSessionCloseout } from "./AgentPlanSessionCloseout";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("./AgentPlanPauseGate", () => ({ planPauseGate: vi.fn() }));
vi.mock("./AgentPlanTurn", () => ({ waitForTurn: vi.fn() }));
vi.mock("./AgentPlanSessionRecords", () => ({
  closedSessionChanges: vi.fn(() => ({ closeout: "confirmed" })),
}));

const node = double({
  run: { id: "run" },
  step: { step: { id: "step" } },
  control: { signal: new AbortController().signal },
});

describe("planStepProgress", () => {
  it("reads the stored todos", async () => {
    const find = vi.fn(async () => ({ todos: [{ id: "t" }] }));
    expect(await planStepProgress(node, double({ find }))).toEqual([
      { id: "t" },
    ]);
    expect(find).toHaveBeenCalledWith("run", "step");
  });

  it("returns an empty list without a service or record", async () => {
    expect(await planStepProgress(node, undefined)).toEqual([]);
    expect(
      await planStepProgress(node, double({ find: async () => undefined })),
    ).toEqual([]);
  });
});

describe("controlledPlanSessionTurn", () => {
  const cleanup = (): {
    readonly close: Mock<() => Promise<PlanSessionCloseout>>;
    readonly save: Mock<
      (changes: Partial<AgentPlanSessionRecord>) => Promise<void>
    >;
  } => ({
    close: vi.fn(async () => ({ closed: double({}), hasRecovered: false })),
    save: vi.fn(async () => {}),
  });

  it("returns the turn after the pause gate", async () => {
    vi.mocked(waitForTurn).mockResolvedValue(undefined);
    vi.mocked(planPauseGate).mockReturnValue(double({ wait: async () => {} }));
    const result = await controlledPlanSessionTurn(
      node,
      double({ turn: Promise.resolve({ output: "x" }) }),
      cleanup(),
    );
    expect(result).toEqual({ output: "x" });
  });

  it("observes a rejected turn and rethrows other errors", async () => {
    const error = new Error("boom");
    vi.mocked(waitForTurn).mockImplementation(async (settled) => {
      await settled;
    });
    vi.mocked(planPauseGate).mockReturnValue(double({ wait: async () => {} }));
    await expect(
      controlledPlanSessionTurn(
        node,
        { turn: Promise.reject(error) },
        cleanup(),
      ),
    ).rejects.toBe(error);
  });

  it("closes and saves after a cancellation", async () => {
    vi.mocked(waitForTurn).mockRejectedValue(new AgentPlanCancelledError());
    const handlers = cleanup();
    const result = await controlledPlanSessionTurn(
      node,
      double({ turn: Promise.resolve({}) }),
      handlers,
    );
    expect(result).toBeNull();
    expect(handlers.save).toHaveBeenCalledWith({
      closeout: "confirmed",
      resultCode: -1,
    });
  });
});
