import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanStepTickets } from "@/backend/agents/AgentPlanStepTickets";

import { buildPlanContract } from "./AgentPlanContract";
import { planSessionReach } from "./AgentPlanSessionAccess";
import {
  buildSessionContract,
  initializeSessionTodos,
} from "./AgentPlanSessionContract";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("@/backend/agents/AgentPlanStepTickets", () => ({
  readPlanStepTickets: vi.fn(),
}));
vi.mock("./AgentPlanContract", () => ({ buildPlanContract: vi.fn() }));
vi.mock("./AgentPlanSessionAccess", () => ({ planSessionReach: vi.fn() }));

const nodeDouble = {
  run: { id: "run-1", userId: "user" },
  snapshot: { plan: { projectId: "project" } },
  step: {
    step: {
      id: "step-1",
      instruction: "base",
      completion: "c",
      completionGate: "g",
    },
  },
};
const node = stubOf(nodeDouble);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(buildPlanContract).mockReturnValue(stubOf({ built: true }));
});

describe("buildSessionContract", () => {
  it("reads the tickets and builds a read-only contract", async () => {
    vi.mocked(readPlanStepTickets).mockReturnValue({ "step-1": ["t1", "t2"] });
    vi.mocked(planSessionReach).mockReturnValue("read");
    const checklist = vi.fn(
      async (...[, , id]: [string, string, string]) => id,
    );
    const prepared = stubOf({
      input: { agent: { connection: { provider: "codex_cli" } } },
      options: { o: 1 },
      instruction: "custom",
    });
    const result = await buildSessionContract(
      node,
      prepared,
      stubOf({
        checklist,
      }),
    );
    expect(checklist).toHaveBeenCalledWith("user", "project", "t1");
    expect(planSessionReach).toHaveBeenCalledWith("codex_cli", { o: 1 });
    expect(buildPlanContract).toHaveBeenCalledWith("custom", ["t1", "t2"], {
      isReadOnly: true,
      completion: "c",
      completionGate: "g",
    });
    expect(result).toEqual({
      reach: "read",
      instruction: "custom",
      contract: { built: true },
    });
  });

  it("falls back to the step instruction and no tickets", async () => {
    vi.mocked(readPlanStepTickets).mockReturnValue({});
    vi.mocked(planSessionReach).mockReturnValue("write" as never);
    const prepared = stubOf({
      input: { agent: { connection: { provider: "x" } } },
    });
    const result = await buildSessionContract(
      node,
      prepared,
      stubOf({
        checklist: vi.fn(),
      }),
    );
    expect(result.instruction).toBe("base");
    expect(buildPlanContract).toHaveBeenCalledWith(
      "base",
      [],
      expect.objectContaining({ isReadOnly: false }),
    );
  });
});

describe("initializeSessionTodos", () => {
  const contract = stubOf({ id: "contract" });

  it("keeps the contract without an attempt", async () => {
    const initialize = vi.fn();
    expect(await initializeSessionTodos(node, contract, { initialize })).toBe(
      contract,
    );
    expect(initialize).not.toHaveBeenCalled();
  });

  it("returns the contract when no progress service initializes", async () => {
    const withAttempt = stubOf({ ...nodeDouble, record: { attemptId: "a" } });
    expect(await initializeSessionTodos(withAttempt, contract, undefined)).toBe(
      contract,
    );
    expect(await initializeSessionTodos(withAttempt, contract, {})).toBe(
      contract,
    );
  });

  it("persists the initial states with the iteration key", async () => {
    const initialize = vi.fn().mockResolvedValue({ id: "stored" });
    const withLoop = stubOf({
      ...nodeDouble,
      record: { attemptId: "a" },
      loop: { loopId: "l", iteration: 2 },
      event: { activation: 3 },
    });
    expect(
      await initializeSessionTodos(withLoop, contract, { initialize }),
    ).toEqual({ id: "stored" });
    expect(initialize).toHaveBeenCalledWith(
      {
        runId: "run-1",
        stepId: "step-1",
        attemptId: "a",
        iteration: '["l",2,3]',
        sourceRunId: undefined,
      },
      contract,
    );
    const plain = stubOf({ ...nodeDouble, record: { attemptId: "a" } });
    await initializeSessionTodos(plain, contract, { initialize });
    expect(initialize.mock.calls[1]?.[0]).toMatchObject({
      iteration: "[null,null,1]",
    });
  });
});
