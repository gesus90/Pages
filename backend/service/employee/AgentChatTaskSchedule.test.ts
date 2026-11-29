import { expect, it, vi } from "vitest";

import {
  AgentChatTaskScheduleError,
  chatTaskTrigger,
  describeChatTaskTrigger,
} from "./AgentChatTaskSchedule";

import type * as AutomationSchedule from "@/backend/service/automation/AutomationSchedule";
import type { AutomationTrigger } from "@/definition/Automation";

const mocks = vi.hoisted(() => ({ weekday: null as number | null }));

vi.mock("@/backend/service/automation/AutomationSchedule", async () => {
  const actual = await vi.importActual<typeof AutomationSchedule>(
    "@/backend/service/automation/AutomationSchedule",
  );
  return {
    ...actual,
    wallClockOf: (instant: number, zone: string) => {
      const clock = actual.wallClockOf(instant, zone);
      return mocks.weekday === null
        ? clock
        : { ...clock, weekday: mocks.weekday };
    },
  };
});

const now = new Date("2026-03-10T10:00:00.000Z");
const timeZone = "UTC";
const context = { timeZone, now };

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof AgentChatTaskScheduleError ? error.code : "other";
  }
  return undefined;
}

it("plans a once trigger in the future", () => {
  expect(
    chatTaskTrigger({ type: "once", at: "2026-03-11T09:00" }, context),
  ).toEqual({ type: "once", at: "2026-03-11T09:00:00.000Z", timeZone });
});

it("rejects a once time that is invalid or has passed", () => {
  expect(
    codeOf(() => chatTaskTrigger({ type: "once", at: "x" }, context)),
  ).toBe("invalid");
  expect(
    codeOf(() =>
      chatTaskTrigger({ type: "once", at: "2026-03-10T09:00" }, context),
    ),
  ).toBe("time_in_past");
});

it("plans intervals and rejects too short ones", () => {
  expect(
    chatTaskTrigger({ type: "interval", every: 1, unit: "hour" }, context),
  ).toEqual({ type: "interval", every: 1, unit: "hour", timeZone });
  expect(
    codeOf(() =>
      chatTaskTrigger({ type: "interval", every: 1, unit: "minute" }, context),
    ),
  ).toBe("invalid");
});

it("plans weekly triggers sorted and without duplicates", () => {
  expect(
    chatTaskTrigger(
      {
        type: "weekly",
        weekdays: [3, 1, 3],
        times: ["10:00", "09:00", "09:00"],
      },
      context,
    ),
  ).toEqual({
    type: "weekly",
    weekdays: [1, 3],
    times: ["09:00", "10:00"],
    timeZone,
  });
});

function describe(
  trigger: AutomationTrigger,
  language: "de" | "en",
  at: Date = now,
): string {
  return describeChatTaskTrigger(trigger, { now: at, language });
}

it("describes once triggers relative to today", () => {
  const once = (at: string | null): AutomationTrigger => ({
    type: "once",
    at,
    timeZone,
  });

  expect(describe(once(null), "de")).toBe("Erledigt");
  expect(describe(once("2026-03-10T09:05:00.000Z"), "de")).toBe(
    "Heute, 10.3., 9:05 Uhr",
  );
  expect(describe(once("2026-03-11T09:05:00.000Z"), "en")).toBe(
    "Tomorrow, 3/11, 09:05",
  );
  expect(describe(once("2026-03-12T09:05:00.000Z"), "en")).toBe(
    "The day after tomorrow, 3/12, 09:05",
  );
  expect(describe(once("2026-03-15T09:05:00.000Z"), "en")).toBe(
    "Sunday, 3/15, 09:05",
  );
  expect(describe(once("2027-03-15T09:05:00.000Z"), "de")).toBe(
    "Montag, 15.3.2027, 9:05 Uhr",
  );
  expect(describe(once("2027-03-15T09:05:00.000Z"), "en")).toBe(
    "Monday, 3/15/2027, 09:05",
  );
  mocks.weekday = 9;
  expect(describe(once("2026-03-15T09:05:00.000Z"), "en")).toBe(
    ", 3/15, 09:05",
  );
  mocks.weekday = null;
});

it("describes intervals in both languages", () => {
  const every = (
    count: number,
    unit: "second" | "minute" | "hour" | "day",
  ): AutomationTrigger => ({ type: "interval", every: count, unit, timeZone });

  expect(describe(every(1, "minute"), "de")).toBe("Jede Minute");
  expect(describe(every(5, "minute"), "de")).toBe("Alle 5 Minuten");
  expect(describe(every(1, "hour"), "de")).toBe("Jede Stunde");
  expect(describe(every(2, "hour"), "en")).toBe("Every 2 hours");
  expect(describe(every(1, "day"), "en")).toBe("Every day");
  expect(describe(every(3, "day"), "de")).toBe("Alle 3 Tage");
  expect(describe(every(1, "hour"), "en")).toBe("Every hour");
  expect(describe(every(90, "second"), "en")).toBe("Every 2 minutes");
  expect(describe(every(10, "second"), "en")).toBe("Every minute");
  expect(describe(every(3, "minute"), "en")).toBe("Every 3 minutes");
  expect(describe(every(1, "minute"), "en")).toBe("Every minute");
  expect(describe(every(1, "day"), "de")).toBe("Jeden Tag");
  expect(describe(every(2, "day"), "en")).toBe("Every 2 days");
  expect(describe(every(2, "hour"), "de")).toBe("Alle 2 Stunden");
});

it("describes weekly triggers", () => {
  const weekly = (weekdays: number[], times: string[]): AutomationTrigger => ({
    type: "weekly",
    weekdays,
    times,
    timeZone,
  });

  expect(describe(weekly([1], ["09:00"]), "de")).toBe(
    "Jeden Montag um 9:00 Uhr",
  );
  expect(describe(weekly([3, 1], ["09:00", "14:30"]), "de")).toBe(
    "Jeden Montag und Mittwoch um 9:00 und 14:30 Uhr",
  );
  expect(describe(weekly([5, 4, 3, 2, 1], ["09:00"]), "en")).toBe(
    "Every weekday (Mon–Fri) at 09:00",
  );
  expect(describe(weekly([1, 2, 3, 4, 5, 6, 7], ["09:00"]), "de")).toBe(
    "Jeden Tag um 9:00 Uhr",
  );
  expect(
    describe(weekly([1, 2, 3, 4, 5, 6, 7], ["08:00", "09:00", "10:00"]), "en"),
  ).toBe("Every day at 08:00, 09:00 and 10:00");
  expect(describe(weekly([2], ["09:00"]), "en")).toBe("Every Tuesday at 09:00");
  expect(describe(weekly([9], ["09:00"]), "en")).toBe("Every  at 09:00");
  expect(describe(weekly([1], new Array<string>(2)), "en")).toBe(
    "Every Monday at  and ",
  );
});

it("describes manual and event triggers as empty", () => {
  expect(describe({ type: "manual" }, "en")).toBe("");
  expect(
    describe({ type: "event" } as unknown as AutomationTrigger, "de"),
  ).toBe("");
});

it("keeps the error code and name", () => {
  const error = new AgentChatTaskScheduleError("invalid");

  expect(error.name).toBe("AgentChatTaskScheduleError");
  expect(error.message).toBe("invalid");
});
