import { expect, it, vi } from "vitest";

import { AgentChatActivity } from "./AgentChatActivity";

it("counts rounds and ends each once", () => {
  const activity = new AgentChatActivity();
  const first = activity.begin("a");
  const second = activity.begin("a");

  expect(activity.isWorking("a")).toBe(true);
  first();
  first();
  expect(activity.isWorking("a")).toBe(true);
  second();
  expect(activity.isWorking("a")).toBe(false);
});

it("tolerates an end after the counter vanished", () => {
  const activity = new AgentChatActivity();
  const end = activity.begin("a");
  (activity as unknown as { jobs: Map<string, number> }).jobs.clear();

  end();

  expect(activity.isWorking("a")).toBe(false);
});

it("returns at once for an idle agent", async () => {
  const wait = vi.fn(async () => undefined);

  expect(
    await new AgentChatActivity().whenIdle({ isBusy: () => false, wait }),
  ).toBe(true);
  expect(wait).not.toHaveBeenCalled();
});

it("waits until the agent is idle", async () => {
  const states = [true, true, false];
  const wait = vi.fn(async () => undefined);

  const result = await new AgentChatActivity().whenIdle({
    isBusy: () => states.shift() ?? false,
    wait,
  });

  expect(result).toBe(true);
  expect(wait).toHaveBeenCalledTimes(2);
});

it("gives up after the longest wait", async () => {
  const result = await new AgentChatActivity().whenIdle({
    isBusy: () => true,
    wait: async () => undefined,
    maximumMilliseconds: 2_000,
  });

  expect(result).toBe(false);
});

it("waits on real timers by default", async () => {
  vi.useFakeTimers();
  const states = [true, false];
  const pending = new AgentChatActivity().whenIdle({
    isBusy: () => states.shift() ?? false,
  });

  await vi.advanceTimersByTimeAsync(2_000);

  expect(await pending).toBe(true);
  vi.useRealTimers();
});
