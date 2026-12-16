import { describe, expect, it, vi } from "vitest";

import { AgentPlanDashboardRunRepository } from "./AgentPlanDashboardRunRepository";

import type { Database, DatabaseValue } from "@/backend/database/Database";

const ROW: readonly DatabaseValue[] = [
  "run",
  "plan",
  "user",
  "2026-01-01T00:00:00.000Z",
  "failed",
];

function fixture(rows: readonly (readonly DatabaseValue[])[] = [ROW]): {
  readonly repository: AgentPlanDashboardRunRepository;
  readonly query: ReturnType<typeof vi.fn<Database["query"]>>;
} {
  const query = vi.fn<Database["query"]>(async () =>
    rows.map((row) => [...row]),
  );
  return { repository: new AgentPlanDashboardRunRepository({ query }), query };
}

const EXPECTED = {
  id: "run",
  planId: "plan",
  userId: "user",
  startedAt: "2026-01-01T00:00:00.000Z",
  status: "failed",
};

describe("AgentPlanDashboardRunRepository", () => {
  it("reads nothing without a visible plan", async () => {
    const { repository, query } = fixture();
    expect(await repository.activeOfPlans([], 5)).toEqual([]);
    expect(
      await repository.openEndsOf("user", [], { since: "s", limit: 5 }),
    ).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it("limits the unfinished runs to the given plans", async () => {
    const { repository, query } = fixture();
    expect(await repository.activeOfPlans(["a", "b"], 5)).toEqual([EXPECTED]);
    const [statement, parameters] = query.mock.calls[0] ?? [];
    expect(statement).toContain("plan_id IN ($plan_0, $plan_1)");
    expect(parameters).toEqual({ plan_0: "a", plan_1: "b", row_limit: 5 });
  });

  it("asks for the newest own open ends inside the window", async () => {
    const { repository, query } = fixture();
    expect(
      await repository.openEndsOf("user", ["a"], { since: "s", limit: 3 }),
    ).toEqual([EXPECTED]);
    const [statement, parameters] = query.mock.calls[0] ?? [];
    expect(statement).toContain("run_position = 1");
    expect(parameters).toEqual({
      plan_0: "a",
      user_id: "user",
      since_at: "s",
      row_limit: 3,
    });
  });

  it("refuses a row with an unknown status", async () => {
    const { repository } = fixture([["run", "plan", "user", "at", "unknown"]]);
    await expect(repository.activeOfPlans(["a"], 1)).rejects.toThrow();
  });
});
