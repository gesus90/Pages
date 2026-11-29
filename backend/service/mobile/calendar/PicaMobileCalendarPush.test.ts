import { describe, expect, it, vi } from "vitest";

import {
  buildPicaMobileCalendarPushMessage,
  describePicaMobileCalendarInvitation,
  PicaMobileCalendarPush,
} from "./PicaMobileCalendarPush";

import type { CalendarInvitationNotice } from "@/backend/service/calendar/CalendarViewer";
import type { PicaMobilePushDevice } from "../notifications/PicaMobileAutomationPush";
import type { PicaMobileCalendarPushServices } from "./PicaMobileCalendarPush";

const logCaughtError = vi.hoisted(() => vi.fn());
vi.mock("@/backend/logging/Logger", async (importOriginal) => {
  const actual: Record<string, unknown> = await importOriginal();
  return { ...actual, logCaughtError };
});

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const notice: CalendarInvitationNotice = {
  eventId: "ev",
  title: "Plan",
  startAt: "2026-11-16T13:30:00Z",
  allDay: false,
  creatorId: "creator",
  creatorName: "Ada",
};

describe("describePicaMobileCalendarInvitation", () => {
  it("words a timed event in the recipient's zone and language", () => {
    const texts = describePicaMobileCalendarInvitation(notice, {
      timeZone: "Europe/Berlin",
      language: "de",
    });
    expect(texts.title).toBe("Einladung: Plan");
    expect(texts.body).toContain("14:30");
    expect(texts.body).toContain("· von Ada");
    expect(texts.start).toBe("2026-11-16T14:30:00+01:00");
    const english = describePicaMobileCalendarInvitation(notice, {
      timeZone: "UTC",
      language: "en",
    });
    expect(english.title).toBe("Invitation: Plan");
    expect(english.body).toContain("· from Ada");
  });

  it("words an all-day event or a plain date with the date only", () => {
    for (const startAt of ["2026-11-16", "2026-11-16T00:00:00Z"]) {
      const texts = describePicaMobileCalendarInvitation(
        { ...notice, startAt, allDay: startAt.length > 10 },
        { timeZone: "UTC", language: "en" },
      );
      expect(texts.start).toBe("2026-11-16");
      expect(texts.body).toContain("Monday");
    }
  });

  it("cleans and shortens names", () => {
    const texts = describePicaMobileCalendarInvitation(
      {
        ...notice,
        title: "a\n\tb   c",
        creatorName: "x".repeat(100),
      },
      { timeZone: "UTC", language: "en" },
    );
    expect(texts.title).toBe("Invitation: a b c");
    expect(texts.body.endsWith(`${"x".repeat(79)}…`)).toBe(true);
  });
});

describe("buildPicaMobileCalendarPushMessage", () => {
  it("builds the push of a device", () => {
    const device = stub<PicaMobilePushDevice>({ token: "tok", ttlSeconds: 60 });
    expect(
      buildPicaMobileCalendarPushMessage(device, "ev", {
        title: "t",
        body: "b",
        start: "s",
      }),
    ).toEqual({
      token: "tok",
      title: "t",
      body: "b",
      data: { kind: "calendar_invitation", eventId: "ev", start: "s" },
      channelId: "pica-calendar-invitations",
      tag: "calendar:ev",
      ttlSeconds: 60,
    });
  });
});

interface Setup {
  readonly push: PicaMobileCalendarPush;
  readonly deliver: ReturnType<typeof vi.fn>;
  readonly isPushAvailable: ReturnType<typeof vi.fn>;
  readonly getUserSettings: ReturnType<typeof vi.fn>;
}

function setup(): Setup {
  const deliver = vi.fn(async () => undefined);
  const isPushAvailable = vi.fn(() => true);
  const getUserSettings = vi.fn(async () => ({
    notifications: { calendarInvitations: true },
    timezone: "Europe/Berlin",
    language: "de",
  }));
  const services = stub<PicaMobileCalendarPushServices>({
    picaMobileNotifications: { isPushAvailable },
    picaMobileAutomationPush: { deliver },
    settingsService: { getUserSettings },
  });
  return {
    push: new PicaMobileCalendarPush(async () => services),
    deliver,
    isPushAvailable,
    getUserSettings,
  };
}

describe("PicaMobileCalendarPush.deliver", () => {
  it("skips when only the creator is invited", async () => {
    const s = setup();
    await s.push.deliver(notice, ["creator"]);
    expect(s.isPushAvailable).not.toHaveBeenCalled();
  });

  it("sends nothing without a configured sender", async () => {
    const s = setup();
    s.isPushAvailable.mockReturnValue(false);
    await s.push.deliver(notice, ["a"]);
    expect(s.getUserSettings).not.toHaveBeenCalled();
  });

  it("hands one push per distinct recipient and builds the message", async () => {
    const s = setup();
    await s.push.deliver(notice, ["a", "a", "creator"]);
    expect(s.deliver).toHaveBeenCalledTimes(1);
    const [userId, build, log] = s.deliver.mock.calls[0] as unknown as [
      string,
      (device: PicaMobilePushDevice) => { tag: string },
      { event: string },
    ];
    expect(userId).toBe("a");
    expect(log.event).toBe("pica_mobile.calendar_push.handed_over");
    expect(build(stub<PicaMobilePushDevice>({ token: "t" })).tag).toBe(
      "calendar:ev",
    );
  });

  it("respects the switch and falls back to the server zone", async () => {
    const s = setup();
    s.getUserSettings.mockResolvedValueOnce({
      notifications: { calendarInvitations: false },
      timezone: null,
      language: "en",
    });
    s.getUserSettings.mockResolvedValueOnce({
      notifications: { calendarInvitations: true },
      timezone: "Not/AZone",
      language: "en",
    });
    s.getUserSettings.mockResolvedValueOnce({
      notifications: { calendarInvitations: true },
      timezone: null,
      language: "en",
    });
    await s.push.deliver(notice, ["a", "b", "c"]);
    expect(s.deliver).toHaveBeenCalledTimes(2);
  });

  it("logs a failing recipient and continues", async () => {
    const s = setup();
    s.getUserSettings.mockRejectedValueOnce(new Error("x"));
    await s.push.deliver(notice, ["a", "b"]);
    expect(logCaughtError).toHaveBeenCalled();
    expect(s.deliver).toHaveBeenCalledTimes(1);
  });
});

describe("PicaMobileCalendarPush.invited", () => {
  it("resolves at once and delivers in the background", async () => {
    const s = setup();
    await expect(s.push.invited(notice, ["a"])).resolves.toBeUndefined();
    await vi.waitFor(() => expect(s.deliver).toHaveBeenCalledTimes(1));
  });

  it("logs a failing background delivery", async () => {
    logCaughtError.mockClear();
    const failure = new Error("services");
    const push = new PicaMobileCalendarPush(async () => {
      throw failure;
    });
    await push.invited(notice, ["a"]);
    await vi.waitFor(() =>
      expect(logCaughtError).toHaveBeenCalledWith(
        "PicaMobileCalendarPush",
        failure,
      ),
    );
  });
});
