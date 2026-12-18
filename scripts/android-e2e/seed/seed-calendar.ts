import { CalendarEventRepository } from "../../../backend/database/repositories/calendar/CalendarEventRepository";
import { CalendarParticipationRepository } from "../../../backend/database/repositories/calendar/CalendarParticipationRepository";

import {
  E2E_ACCOUNTS,
  E2E_CALENDAR,
  E2E_GROUPS,
  E2E_PROJECTS,
  E2E_TIME_ZONE,
} from "./e2e-fixtures";

import type { NewCalendarEvent } from "../../../backend/database/repositories/calendar/CalendarEventRepository";
import type { SeedContext, SeedCounts } from "./seed-support";

const ONE_HOUR = 60;

function dateOf(isoTime: string): string {
  return isoTime.slice(0, 10);
}

function timedEvents(context: SeedContext): readonly NewCalendarEvent[] {
  const { clock } = context;
  const base = {
    allDay: false,
    timeZone: E2E_TIME_ZONE,
    createdBy: E2E_ACCOUNTS.admin.id,
    recurrence: null,
  } as const;
  return [
    {
      ...base,
      id: E2E_CALENDAR.planning.id,
      title: E2E_CALENDAR.planning.title,
      description: E2E_CALENDAR.planning.description,
      startAt: clock.afterDays(1),
      endAt: clock.afterMinutes(1440 + ONE_HOUR),
      projectId: E2E_PROJECTS.visible.id,
    },
    {
      ...base,
      id: E2E_CALENDAR.standup.id,
      title: E2E_CALENDAR.standup.title,
      description: E2E_CALENDAR.standup.description,
      startAt: clock.afterMinutes(ONE_HOUR),
      endAt: clock.afterMinutes(ONE_HOUR + 15),
      projectId: null,
      recurrence: {
        frequency: "weekly",
        interval: 1,
        weekdays: ["mo", "tu", "we", "th", "fr"],
        until: null,
        count: 10,
      },
    },
    {
      ...base,
      id: E2E_CALENDAR.private.id,
      title: E2E_CALENDAR.private.title,
      description: E2E_CALENDAR.private.description,
      startAt: clock.afterMinutes(180),
      endAt: clock.afterMinutes(180 + ONE_HOUR),
      projectId: null,
    },
  ];
}

function allDayEvent(context: SeedContext): NewCalendarEvent {
  return {
    id: E2E_CALENDAR.releaseWindow.id,
    title: E2E_CALENDAR.releaseWindow.title,
    description: E2E_CALENDAR.releaseWindow.description,
    allDay: true,
    startAt: dateOf(context.clock.afterDays(2)),
    endAt: dateOf(context.clock.afterDays(3)),
    timeZone: E2E_TIME_ZONE,
    projectId: E2E_PROJECTS.visible.id,
    createdBy: E2E_ACCOUNTS.admin.id,
    recurrence: null,
  };
}

/**
 * Writes the calendar entries: a meeting, a weekly series, an all-day entry
 * and a private entry of the administrator.
 * @param context - The database and the fixed clock.
 * @returns What was written.
 * @remarks
 * The entries differ in who sees them: invitations name E2E Anna and the plan
 * group, the project calendar follows project membership, and one entry has
 * neither, so only its creator sees it. No title equals one the Pica Mobile
 * runner creates and counts.
 */
export async function seedCalendar(context: SeedContext): Promise<SeedCounts> {
  const events = new CalendarEventRepository(context.database);
  const participation = new CalendarParticipationRepository(context.database);
  const all = [...timedEvents(context), allDayEvent(context)];
  for (const event of all) await events.insert(event);
  await participation.replaceInvitations(E2E_CALENDAR.planning.id, [
    { kind: "person", id: E2E_ACCOUNTS.userA.id },
  ]);
  await participation.replaceInvitations(E2E_CALENDAR.standup.id, [
    { kind: "group", id: E2E_GROUPS.planTeam.id },
  ]);
  return { calendarEvents: all.length, calendarInvitations: 2 };
}
