import { describe, expect, it, vi } from "vitest";

import { readPicaMobileCapabilities } from "./PicaMobileCapabilities";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

type Options = Parameters<typeof readPicaMobileCapabilities>[0];

const session = { userId: "u1", sessionToken: "t" };

function stub<T>(value: unknown): T {
  return value as T;
}

function read(values: Record<string, unknown>): Promise<readonly string[]> {
  return readPicaMobileCapabilities(stub<Options>(values), session);
}

describe("readPicaMobileCapabilities", () => {
  it("names nothing without providers", async () => {
    await expect(read({})).resolves.toEqual([]);
  });

  it("names the extensions of the present providers", async () => {
    await expect(
      read({
        dashboard: {},
        plans: {},
        chat: {},
        conversations: {},
        calendar: {},
      }),
    ).resolves.toEqual([
      "dashboard.v1",
      "plans.v1",
      "plans.flow.v1",
      "chat.v1",
      "conversations.v1",
      "conversations.mentions.v1",
      "calendar.v1",
    ]);
  });

  it("adds run control, chat deletion and streaming when offered", async () => {
    await expect(
      read({
        plans: { control: {} },
        chat: { canDelete: true },
        conversations: {},
        answers: {},
      }),
    ).resolves.toEqual([
      "plans.v1",
      "plans.flow.v1",
      "plans.control.v1",
      "chat.v1",
      "chat.delete",
      "conversations.v1",
      "conversations.mentions.v1",
      "conversations.stream.v1",
    ]);
  });

  it("adds plan editing when offered", async () => {
    await expect(read({ plans: { edit: {} } })).resolves.toEqual([
      "plans.v1",
      "plans.flow.v1",
      "plans.edit.v1",
    ]);
  });

  it("does not stream answers without conversations", async () => {
    await expect(read({ answers: {} })).resolves.toEqual([]);
  });

  it("names speech only while a model is available", async () => {
    const speech = (
      isAvailable: () => Promise<boolean>,
    ): { isAvailable: () => Promise<boolean> } => ({
      isAvailable,
    });

    await expect(read({ speech: speech(async () => true) })).resolves.toEqual([
      "speech.v1",
    ]);
    await expect(read({ speech: speech(async () => false) })).resolves.toEqual(
      [],
    );
    await expect(
      read({
        speech: speech(async () => {
          throw new Error("down");
        }),
      }),
    ).resolves.toEqual([]);
  });

  it("names notifications and push when it is available", async () => {
    const notifications = (
      isPushAvailable: () => Promise<boolean>,
    ): { isPushAvailable: () => Promise<boolean> } => ({
      isPushAvailable,
    });

    await expect(
      read({ notifications: notifications(async () => true) }),
    ).resolves.toEqual([
      "notifications.v1",
      "notifications.team.v1",
      "notifications.push.fcm",
    ]);
    await expect(
      read({ notifications: notifications(async () => false) }),
    ).resolves.toEqual(["notifications.v1", "notifications.team.v1"]);
    await expect(
      read({
        notifications: notifications(async () => {
          throw new Error("down");
        }),
      }),
    ).resolves.toEqual(["notifications.v1", "notifications.team.v1"]);
  });
});

describe("readPicaMobileCapabilities for plans, usage and tickets", () => {
  it("adds team plan runs when the plans provider reads them", async () => {
    await expect(read({ plans: { readsTeamRuns: true } })).resolves.toEqual([
      "plans.v1",
      "plans.flow.v1",
      "plans.team.v1",
    ]);
  });

  it("names usage only while the provider is available", async () => {
    const usage = (
      isAvailable: () => Promise<boolean>,
    ): { isAvailable: () => Promise<boolean> } => ({ isAvailable });

    await expect(read({ usage: usage(async () => true) })).resolves.toEqual([
      "usage.v1",
    ]);
    await expect(read({ usage: usage(async () => false) })).resolves.toEqual(
      [],
    );
    await expect(
      read({
        usage: usage(async () => {
          throw new Error("down");
        }),
      }),
    ).resolves.toEqual([]);
  });

  it("names tickets when the provider is present", async () => {
    await expect(read({ tickets: {} })).resolves.toEqual(["tickets.v1"]);
  });
});
