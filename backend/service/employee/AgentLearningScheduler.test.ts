import { afterEach, expect, it, vi } from "vitest";

import { AgentLearningScheduler } from "./AgentLearningScheduler";

import type { EmployeeStore } from "@/backend/database/repositories/employee/EmployeeStore";
import type { AgentLearningService } from "./AgentLearningService";

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

afterEach(() => {
  vi.useRealTimers();
  mocks.logged.mockReset();
});

function setup(agents: unknown[]): {
  scheduler: AgentLearningScheduler;
  list: ReturnType<typeof vi.fn>;
  run: ReturnType<typeof vi.fn>;
} {
  const list = vi.fn().mockResolvedValue(agents);
  const run = vi.fn().mockResolvedValue(undefined);
  const learning = {
    isDue: vi.fn(async (agent: { due: boolean }) => agent.due),
    run,
  } as unknown as AgentLearningService;
  const store = { employees: () => ({ list }) } as unknown as EmployeeStore;
  return { scheduler: new AgentLearningScheduler(store, learning), list, run };
}

it("runs only due agents with their trigger", async () => {
  const { scheduler, run } = setup([
    { userId: "a", due: true, dreamRequest: { trigger: "manual" } },
    { userId: "b", due: true, dreamRequest: null },
    { userId: "c", due: false },
  ]);

  await scheduler.runDue();

  expect(run).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenNthCalledWith(1, "a", { trigger: "manual" });
  expect(run).toHaveBeenNthCalledWith(2, "b", { trigger: "schedule" });
});

it("shares a running look and logs failures", async () => {
  const { scheduler, list } = setup([]);
  list.mockRejectedValue(new Error("down"));

  const first = scheduler.runDue();

  expect(scheduler.runDue()).toBe(first);
  await first;
  expect(mocks.logged).toHaveBeenCalledWith(
    "AgentLearningScheduler",
    expect.any(Error),
  );
});

it("ticks on a timer once and stops on shutdown", async () => {
  vi.useFakeTimers();
  const { scheduler, list } = setup([]);

  scheduler.start();
  scheduler.start();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(list).toHaveBeenCalledTimes(1);

  await scheduler.shutdown();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(list).toHaveBeenCalledTimes(1);
  await scheduler.shutdown();
});
