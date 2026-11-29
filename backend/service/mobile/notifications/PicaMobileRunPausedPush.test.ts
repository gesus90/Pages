import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  buildPicaMobileRunPausedPushMessage,
  PicaMobileRunPausedPush,
} from "./PicaMobileRunPausedPush";

import type { PicaMobilePushDevice } from "./PicaMobileAutomationPush";
import type { PicaMobileRunPausedNotice } from "./PicaMobileRunPausedPush";
import type { AgentPlanRun } from "@/definition/AgentPlan";

vi.mock(import("@/backend/logging/Logger"), async (importOriginal) => ({
  ...(await importOriginal()),
  logCaughtError: vi.fn(),
}));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const notice: PicaMobileRunPausedNotice = {
  runId: "run",
  planId: "plan",
  planName: "Release  plan",
  accountId: "acc",
  occurredAt: "2026-05-01T00:00:00.000Z",
  pausedAt: "2026-05-01T00:00:00.000Z",
};

function device(overrides: Record<string, unknown> = {}): PicaMobilePushDevice {
  return stub({
    token: "t",
    instanceId: "inst",
    ttlSeconds: 20,
    registration: { locale: "en", preview: "details", ...overrides },
  });
}

describe("buildPicaMobileRunPausedPushMessage", () => {
  it("names the plan with details", () => {
    expect(buildPicaMobileRunPausedPushMessage(device(), notice)).toEqual({
      token: "t",
      title: "Plan paused",
      body: "Release plan",
      data: {
        pica_v: "1",
        pica_type: "run_paused",
        pica_instance: "inst",
        pica_account: "acc",
        pica_plan: "plan",
        pica_run: "run",
        pica_at: notice.pausedAt,
        tag: `run:run:paused:${notice.pausedAt}`,
      },
      channelId: "pica-plan-results",
      tag: `run:run:paused:${notice.pausedAt}`,
      ttlSeconds: 20,
    });
  });

  it("stays generic when hidden, blank or in German, and shortens long names", () => {
    expect(
      buildPicaMobileRunPausedPushMessage(
        device({ preview: "hidden", locale: "de" }),
        notice,
      ),
    ).toMatchObject({
      title: "Plan pausiert",
      body: "Zum Anzeigen der Details entsperren.",
    });
    expect(
      buildPicaMobileRunPausedPushMessage(device(), {
        ...notice,
        planName: "  ",
      }).body,
    ).toBe("Unlock to view details.");
    expect(
      buildPicaMobileRunPausedPushMessage(device(), {
        ...notice,
        planName: "p".repeat(90),
      }).body,
    ).toBe(`${"p".repeat(79)}…`);
  });
});

function run(
  status: string,
  extra: Record<string, unknown> = {},
): AgentPlanRun {
  return stub({
    id: "run",
    planId: "plan",
    userId: "starter",
    status,
    steps: [],
    ...extra,
  });
}

function setup(overrides: { access?: unknown; wants?: boolean } = {}): {
  observer: PicaMobileRunPausedPush;
  deliver: ReturnType<typeof vi.fn>;
  read: ReturnType<typeof vi.fn>;
  listTeamRecipients: ReturnType<typeof vi.fn>;
} {
  const deliver = vi.fn(async () => undefined);
  const read = vi.fn(async () =>
    overrides.access === undefined
      ? { status: "granted", plan: { id: "plan", name: "Plan" } }
      : overrides.access,
  );
  const listTeamRecipients = vi.fn(async () => [
    { accountId: "member" },
    { accountId: "starter" },
  ]);
  const observer = new PicaMobileRunPausedPush({
    runs: stub({ read }),
    preferences: stub({
      find: async () => ({
        receiveNotifications: overrides.wants ?? true,
        planAllStatuses: true,
        planInterruptions: true,
      }),
      listTeamRecipients,
    }),
    push: stub({ deliver }),
    now: () => new Date("2026-05-02T00:00:00.000Z"),
  });

  return { observer, deliver, read, listTeamRecipients };
}

describe("PicaMobileRunPausedPush", () => {
  beforeEach(() => {
    vi.mocked(logCaughtError).mockClear();
  });

  it("notifies the starter and the team once for each run that paused", async () => {
    const { observer, deliver } = setup();

    observer.runChanged(
      run("running"),
      run("paused", {
        pauseBoundary: { pausedAt: "2026-05-01T10:00:00.000Z" },
      }),
    );
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2));

    const build = deliver.mock.calls[0]?.[1] as (
      pushDevice: PicaMobilePushDevice,
    ) => { tag: string };
    expect(build(device()).tag).toBe("run:run:paused:2026-05-01T10:00:00.000Z");
  });

  it("falls back to the observation time without a pause boundary", async () => {
    const { observer, deliver } = setup();

    await observer.notify(run("paused"));

    const build = deliver.mock.calls[0]?.[1] as (
      pushDevice: PicaMobilePushDevice,
    ) => { tag: string };
    expect(build(device()).tag).toBe("run:run:paused:2026-05-02T00:00:00.000Z");
  });

  it("announces nothing for other transitions", () => {
    const { observer, read } = setup();

    observer.runChanged(run("running"), run("pausing"));
    observer.runChanged(run("paused"), run("paused"));

    expect(read).not.toHaveBeenCalled();
  });

  it("skips accounts without rights or without the matching choice", async () => {
    const denied = setup({ access: { status: "denied" } });
    await denied.observer.notify(run("paused"));
    expect(denied.deliver).not.toHaveBeenCalled();

    const unwanted = setup({ wants: false });
    await unwanted.observer.notify(run("paused"));
    expect(unwanted.deliver).not.toHaveBeenCalled();
  });

  it("logs a failure for one account and continues with the next", async () => {
    const { observer, deliver, read } = setup();
    read.mockRejectedValueOnce(new Error("db"));

    await observer.notify(run("paused"));

    expect(logCaughtError).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("logs a failure that reaches the background task", async () => {
    const { observer, listTeamRecipients } = setup();
    listTeamRecipients.mockRejectedValue(new Error("db"));

    observer.runChanged(run("running"), run("paused"));
    await vi.waitFor(() => expect(logCaughtError).toHaveBeenCalledTimes(1));
  });

  it("uses the system clock by default", async () => {
    const read = vi.fn(async () => ({ status: "denied" }));
    const observer = new PicaMobileRunPausedPush({
      runs: stub({ read }),
      preferences: stub({ listTeamRecipients: async () => [] }),
      push: stub({ deliver: vi.fn() }),
    });

    await observer.notify(run("paused"));

    expect(read).toHaveBeenCalledTimes(1);
  });
});
