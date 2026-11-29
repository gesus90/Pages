import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { ClaudeMonthlyBudget } from "./ClaudeMonthlyBudget";

interface RepositoryDouble {
  readonly limit: Mock<(userId: string) => Promise<number | null>>;
  readonly spent: Mock<
    (
      userId: string,
      since: string,
    ) => Promise<{ readonly known: number; readonly unknownSessions: number }>
  >;
}

function repositoryOf(limit: number | null, known: number): RepositoryDouble {
  return {
    limit: vi.fn((userId: string) => {
      void userId;
      return Promise.resolve(limit);
    }),
    spent: vi.fn((userId: string, since: string) => {
      void userId;
      void since;
      return Promise.resolve({ known, unknownSessions: 0 });
    }),
  };
}

const fixedNow = (): Date => new Date("2026-03-17T10:00:00.000Z");

describe("ClaudeMonthlyBudget", () => {
  it("accepts a user without a limit and reads no spending", async () => {
    const repository = repositoryOf(null, 0);
    const budget = new ClaudeMonthlyBudget(repository, fixedNow);

    await expect(budget.require("user-1")).resolves.toBeUndefined();
    expect(repository.spent).not.toHaveBeenCalled();
  });

  it("reads the spending since the start of the UTC month", async () => {
    const repository = repositoryOf(10, 9.99);
    const budget = new ClaudeMonthlyBudget(repository, fixedNow);

    await expect(budget.require("user-1")).resolves.toBeUndefined();
    expect(repository.spent).toHaveBeenCalledWith(
      "user-1",
      "2026-03-01T00:00:00.000Z",
    );
  });

  it("refuses a step once the spending reached the limit", async () => {
    const budget = new ClaudeMonthlyBudget(repositoryOf(10, 10), fixedNow);

    await expect(budget.require("user-1")).rejects.toBeInstanceOf(AgentError);
  });

  it("uses the current time by default", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-31T23:59:59.000Z"));
    try {
      const repository = repositoryOf(5, 0);
      await new ClaudeMonthlyBudget(repository).require("user-2");

      expect(repository.spent).toHaveBeenCalledWith(
        "user-2",
        "2027-01-01T00:00:00.000Z",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
