import { describe, expect, it, vi } from "vitest";

import {
  PicaMobileNotificationService,
  type PicaMobileNotificationParts,
} from "./PicaMobileNotificationService";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const preference = {
  accountId: "user",
  teamRuns: true,
  receiveNotifications: true,
  chats: false,
  pica: true,
  planInterruptions: true,
  planCompletions: false,
  planAllStatuses: true,
};

function build(
  options: { isPushAvailable?: boolean; withClock?: boolean } = {},
): {
  service: PicaMobileNotificationService;
  mocks: Record<string, ReturnType<typeof vi.fn>>;
} {
  const mocks = {
    register: vi.fn(async () => "registered"),
    unregister: vi.fn(async () => undefined),
    read: vi.fn(async () => "event"),
    find: vi.fn(async () => preference),
    setTeamRuns: vi.fn(async () => undefined),
    setChoices: vi.fn(async () => preference),
    start: vi.fn(),
    detach: vi.fn(),
    recorderStop: vi.fn(async () => undefined),
    dispatcherStop: vi.fn(async () => undefined),
  };
  const parts = stub<PicaMobileNotificationParts>({
    registrations: { register: mocks.register, unregister: mocks.unregister },
    events: { read: mocks.read },
    recorder: { stop: mocks.recorderStop },
    dispatcher: { start: mocks.start, stop: mocks.dispatcherStop },
    preferences: {
      find: mocks.find,
      setTeamRuns: mocks.setTeamRuns,
      setChoices: mocks.setChoices,
    },
    isPushAvailable: options.isPushAvailable ?? true,
    detach: mocks.detach,
    ...(options.withClock === true
      ? { now: () => new Date("2026-02-03T04:05:06.000Z") }
      : {}),
  });

  return { service: new PicaMobileNotificationService(parts), mocks };
}

describe("PicaMobileNotificationService", () => {
  it("delegates registrations and event reads", async () => {
    const { service, mocks } = build();

    expect(service.isPushAvailable()).toBe(true);
    expect(await service.register(stub({ accountId: "a" }))).toBe("registered");
    await service.unregister("a", "d");
    expect(mocks.unregister).toHaveBeenCalledWith("a", "d");
    expect(await service.readEvent("a", "e")).toBe("event");
    expect(await service.readChoices("a")).toBe(preference);
  });

  it("reads settings with team runs depending on push", async () => {
    expect((await build().service.readSettings("user")).teamRuns).toEqual({
      isAvailable: true,
      isEnabled: true,
    });
    expect(
      (await build({ isPushAvailable: false }).service.readSettings("user"))
        .teamRuns,
    ).toEqual({ isAvailable: false, isEnabled: false });
  });

  it("saves choices with the injected clock", async () => {
    const { service, mocks } = build({ withClock: true });

    await service.changeChoices("user", { teamRuns: true, chats: true });

    const now = "2026-02-03T04:05:06.000Z";
    expect(mocks.setTeamRuns).toHaveBeenCalledWith("user", true, now);
    expect(mocks.setChoices).toHaveBeenCalledWith(
      "user",
      { teamRuns: true, chats: true },
      now,
    );
  });

  it("saves choices with the system clock and without team runs", async () => {
    const { service, mocks } = build();

    await service.changeChoices("user", { chats: true });

    expect(mocks.setTeamRuns).not.toHaveBeenCalled();
    expect(mocks.setChoices).toHaveBeenCalled();
  });

  it("answers an empty change with the current settings", async () => {
    const result = await build().service.changeSettings("user", {});

    expect(result.kind).toBe("ready");
  });

  it("refuses team runs without a push sender", async () => {
    const { service, mocks } = build({ isPushAvailable: false });

    expect(await service.changeSettings("user", { teamRuns: true })).toEqual({
      kind: "pushUnavailable",
    });
    expect(mocks.setChoices).not.toHaveBeenCalled();
  });

  it("stores a change and answers the stored settings", async () => {
    const result = await build({
      isPushAvailable: false,
    }).service.changeSettings("user", { teamRuns: false });

    expect(result).toMatchObject({
      kind: "ready",
      payload: { accountId: "user", chats: false },
    });
  });

  it("starts and stops the parts in order", async () => {
    const { service, mocks } = build();

    service.start();
    await service.stop();

    expect(mocks.start).toHaveBeenCalled();
    expect(mocks.detach).toHaveBeenCalled();
    expect(mocks.recorderStop).toHaveBeenCalled();
    expect(mocks.dispatcherStop).toHaveBeenCalled();
  });
});
