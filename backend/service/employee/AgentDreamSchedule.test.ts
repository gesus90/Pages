import { afterEach, expect, it, vi } from "vitest";

import { AGENT_DREAM_DEFAULT_SCHEDULE } from "@/definition/AgentDreaming";

import {
  isDreamDue,
  isValidDreamSchedule,
  nextDreamRun,
} from "./AgentDreamSchedule";

import type { AgentDreamScheduleSource } from "./AgentDreamSchedule";
import type { AgentDreamSchedule } from "@/definition/AgentDreaming";

afterEach(() => {
  vi.restoreAllMocks();
});

function schedule(change: Partial<AgentDreamSchedule>): AgentDreamSchedule {
  return { ...AGENT_DREAM_DEFAULT_SCHEDULE, ...change };
}

function agent(
  change: Partial<AgentDreamSchedule>,
  extra: Partial<AgentDreamScheduleSource> = {},
): AgentDreamScheduleSource {
  return {
    dreamSchedule: schedule(change),
    lastLearningAt: "2026-03-10 12:00:00",
    createdAt: "2026-01-01 00:00:00",
    dreamRequest: null,
    ...extra,
  };
}

function local(date: Date | null): string | null {
  if (date === null) return null;
  const pad = (number: number): string => String(number).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

it("accepts the default schedule and weekly schedules", () => {
  expect(isValidDreamSchedule(AGENT_DREAM_DEFAULT_SCHEDULE)).toBe(true);
  expect(isValidDreamSchedule(schedule({ time: "04:30" }))).toBe(true);
  expect(isValidDreamSchedule(schedule({ interval: 7, weekday: 3 }))).toBe(
    true,
  );
});

it("rejects intervals outside the range or not whole", () => {
  expect(isValidDreamSchedule(schedule({ interval: 1.5 }))).toBe(false);
  expect(isValidDreamSchedule(schedule({ interval: 0 }))).toBe(false);
  expect(isValidDreamSchedule(schedule({ interval: 31 }))).toBe(false);
  expect(isValidDreamSchedule(schedule({ unit: "hours", interval: 721 }))).toBe(
    false,
  );
});

it("rejects a malformed time and a time for hours", () => {
  expect(isValidDreamSchedule(schedule({ time: "25:00" }))).toBe(false);
  expect(isValidDreamSchedule(schedule({ unit: "hours", time: "03:00" }))).toBe(
    false,
  );
  expect(isValidDreamSchedule(schedule({ unit: "hours", interval: 5 }))).toBe(
    true,
  );
});

it("rejects a weekday outside a weekly schedule", () => {
  expect(isValidDreamSchedule(schedule({ interval: 2, weekday: 1 }))).toBe(
    false,
  );
  expect(
    isValidDreamSchedule(schedule({ unit: "hours", interval: 7, weekday: 1 })),
  ).toBe(false);
  expect(isValidDreamSchedule(schedule({ interval: 7, weekday: 0 }))).toBe(
    false,
  );
  expect(isValidDreamSchedule(schedule({ interval: 7, weekday: 8 }))).toBe(
    false,
  );
  expect(isValidDreamSchedule(schedule({ interval: 7, weekday: 1.5 }))).toBe(
    false,
  );
});

it("has no next run while the dream run is off", () => {
  expect(nextDreamRun(agent({ isEnabled: false }), "03:00")).toBeNull();
});

it("counts hours from the last run, or the creation without one", () => {
  const hours = { unit: "hours", interval: 5 } as const;

  expect(nextDreamRun(agent(hours), "03:00")?.toISOString()).toBe(
    "2026-03-10T17:00:00.000Z",
  );
  expect(
    nextDreamRun(
      agent(hours, { lastLearningAt: null }),
      "03:00",
    )?.toISOString(),
  ).toBe("2026-01-01T05:00:00.000Z");
});

it("runs daily at the time of the instance", () => {
  const next = nextDreamRun(agent({}), "03:00");

  expect(local(next)).toMatch(/^2026-03-1[01] 03:00$/u);
  expect(next?.getTime()).toBeGreaterThan(Date.parse("2026-03-10T12:00:00Z"));
});

it("prefers its own time and skips days at an interval", () => {
  const daily = nextDreamRun(agent({ time: "04:15" }), "03:00");
  const every = nextDreamRun(agent({ time: "04:15", interval: 3 }), "03:00");

  expect(daily?.getHours()).toBe(4);
  expect(daily?.getMinutes()).toBe(15);
  expect((every?.getTime() ?? 0) - (daily?.getTime() ?? 0)).toBeGreaterThan(
    1.5 * 86_400_000,
  );
});

it("runs weekly on the chosen weekday", () => {
  const next = nextDreamRun(agent({ interval: 7, weekday: 7 }), "03:00");

  expect(next?.getDay()).toBe(0);
  expect(next?.getTime()).toBeGreaterThan(Date.parse("2026-03-10T12:00:00Z"));
});

it("falls back to the default time for an unreadable time", () => {
  const next = nextDreamRun(agent({ time: "nonsense" }), "99:99");

  expect(next?.getHours()).toBe(3);
  expect(next?.getMinutes()).toBe(0);
});

it("falls back to midnight values for a time without parts", () => {
  vi.spyOn(String.prototype, "split").mockReturnValueOnce([]);
  const next = nextDreamRun(agent({ time: "04:15" }), "03:00");

  expect(next?.getHours()).toBe(3);
  expect(next?.getMinutes()).toBe(0);
});

it("falls back to zero minutes for a time without minutes", () => {
  vi.spyOn(String.prototype, "split").mockReturnValueOnce(["5"]);
  const next = nextDreamRun(agent({ time: "04:15" }), "03:00");

  expect(next?.getHours()).toBe(5);
  expect(next?.getMinutes()).toBe(0);
});

it("is due for a requested run whatever the switch says", () => {
  const requested = agent(
    { isEnabled: false },
    {
      dreamRequest: { at: "2026-03-10 12:00:00", trigger: "manual" },
    },
  );

  expect(isDreamDue(requested, new Date(0), "03:00")).toBe(true);
});

it("is not due while off or before the next run", () => {
  const now = new Date("2026-03-10T13:00:00Z");

  expect(isDreamDue(agent({ isEnabled: false }), now, "03:00")).toBe(false);
  expect(isDreamDue(agent({ unit: "hours", interval: 5 }), now, "03:00")).toBe(
    false,
  );
});

it("is due once the next run has come", () => {
  const now = new Date("2026-03-10T17:00:00Z");

  expect(isDreamDue(agent({ unit: "hours", interval: 5 }), now, "03:00")).toBe(
    true,
  );
});
