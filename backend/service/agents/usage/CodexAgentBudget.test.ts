import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { CodexAgentBudget } from "./CodexAgentBudget";

describe("CodexAgentBudget", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not query usage when no limit is set", async () => {
    const monthlyCost =
      vi.fn<(agentId: string, month: string) => Promise<number>>();
    const budget = new CodexAgentBudget({ monthlyCost });
    await expect(
      budget.requireAvailable("agent", undefined),
    ).resolves.toBeUndefined();
    expect(monthlyCost).not.toHaveBeenCalled();
  });

  it("queries the current UTC month and accepts spending below the limit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-31T23:59:59.000Z"));
    const monthlyCost = vi
      .fn<(agentId: string, month: string) => Promise<number>>()
      .mockResolvedValue(4.99);
    const budget = new CodexAgentBudget({ monthlyCost });
    await expect(budget.requireAvailable("agent", 5)).resolves.toBeUndefined();
    expect(monthlyCost).toHaveBeenCalledWith("agent", "2026-03");
  });

  it("refuses once the spending reaches the limit", async () => {
    const monthlyCost = vi
      .fn<(agentId: string, month: string) => Promise<number>>()
      .mockResolvedValue(5);
    const budget = new CodexAgentBudget({ monthlyCost });
    const failure = await budget
      .requireAvailable("agent", 5)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AgentError);
    expect(failure).toMatchObject({ code: "codex_monthly_cost_limit" });
  });
});
