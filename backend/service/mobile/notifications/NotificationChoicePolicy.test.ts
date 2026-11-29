import { describe, expect, it } from "vitest";

import {
  wantsChatMessage,
  wantsPlanEvent,
  wantsPlanInterruption,
} from "./NotificationChoicePolicy";

import { DEFAULT_NOTIFICATION_CHOICES } from "@/definition/PicaMobileNotifications";

import type { NotificationChoices } from "@/definition/PicaMobileNotifications";

function choices(
  overrides: Partial<NotificationChoices> = {},
): NotificationChoices {
  return { ...DEFAULT_NOTIFICATION_CHOICES, ...overrides };
}

describe("wantsPlanEvent", () => {
  it("wants nothing while the main switch is off", () => {
    expect(
      wantsPlanEvent(
        choices({ receiveNotifications: false, planAllStatuses: true }),
        "run_failed",
      ),
    ).toBe(false);
  });

  it("wants every event with all status changes selected", () => {
    expect(
      wantsPlanEvent(choices({ planAllStatuses: true }), "step_started"),
    ).toBe(true);
  });

  it("never wants a started step without all status changes", () => {
    expect(wantsPlanEvent(choices(), "step_started")).toBe(false);
  });

  it("follows the completion choice for a success", () => {
    expect(
      wantsPlanEvent(choices({ planCompletions: true }), "run_succeeded"),
    ).toBe(true);
    expect(
      wantsPlanEvent(choices({ planCompletions: false }), "run_succeeded"),
    ).toBe(false);
  });

  it("follows the interruption choice for a failure or cancellation", () => {
    expect(wantsPlanEvent(choices(), "run_failed")).toBe(true);
    expect(
      wantsPlanEvent(choices({ planInterruptions: false }), "run_cancelled"),
    ).toBe(false);
  });
});

describe("wantsPlanInterruption", () => {
  it("needs the main switch and one of the two kinds", () => {
    expect(wantsPlanInterruption(choices())).toBe(true);
    expect(
      wantsPlanInterruption(
        choices({ planInterruptions: false, planAllStatuses: true }),
      ),
    ).toBe(true);
    expect(wantsPlanInterruption(choices({ planInterruptions: false }))).toBe(
      false,
    );
    expect(
      wantsPlanInterruption(choices({ receiveNotifications: false })),
    ).toBe(false);
  });
});

describe("wantsChatMessage", () => {
  it("separates Pica messages from chats", () => {
    const onlyPica = choices({ chats: false });
    const onlyChats = choices({ pica: false });

    expect(wantsChatMessage(onlyPica, true)).toBe(true);
    expect(wantsChatMessage(onlyPica, false)).toBe(false);
    expect(wantsChatMessage(onlyChats, false)).toBe(true);
    expect(wantsChatMessage(onlyChats, true)).toBe(false);
  });

  it("wants nothing while the main switch is off", () => {
    expect(
      wantsChatMessage(choices({ receiveNotifications: false }), false),
    ).toBe(false);
  });
});
