import { beforeEach, describe, expect, it, vi } from "vitest";

import { logEvent } from "@/backend/logging/Logger";

import {
  buildAutomationPushMessage,
  PicaMobileAutomationPush,
} from "./PicaMobileAutomationPush";

import type {
  AutomationRunNotice,
  PicaMobileAutomationPushOptions,
} from "./PicaMobileAutomationPush";

vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const notice: AutomationRunNotice = {
  automationId: "auto",
  automationName: "Nightly  report",
  runId: "run 1",
  outcome: "ok",
  endedAt: "2026-04-05T13:45:00.000Z",
};

function registration(
  overrides: Record<string, unknown> = {},
): Parameters<typeof buildAutomationPushMessage>[0]["registration"] {
  return stub({
    deviceId: "dev",
    accountId: "acc",
    sessionId: "sess",
    tokenEncrypted: "enc",
    locale: "en",
    preview: "details",
    ...overrides,
  });
}

function message(
  overrides: Record<string, unknown> = {},
  next: AutomationRunNotice = notice,
): ReturnType<typeof buildAutomationPushMessage> {
  return buildAutomationPushMessage({
    token: "t",
    instanceId: "inst",
    registration: registration(overrides),
    notice: next,
    ttlSeconds: 30,
  });
}

describe("buildAutomationPushMessage", () => {
  it("names the automation, result and time with details", () => {
    const built = message();

    expect(built.title).toBe("Nightly report");
    expect(built.body).toContain("Succeeded");
    expect(built.body).toContain("UTC");
    expect(built).toMatchObject({
      channelId: "pica-plan-results",
      tag: "automation:auto",
      ttlSeconds: 30,
    });
    expect(built.data.pica_link).toBe("/automationen?tab=history&run=run%201");
  });

  it("stays generic when hidden, in either language", () => {
    expect(message({ preview: "hidden" })).toMatchObject({
      title: "Automation finished",
      body: "Unlock to view details.",
    });
    expect(message({ preview: "hidden", locale: "de" })).toMatchObject({
      title: "Automation beendet",
    });
  });

  it("writes German results and shortens a long name", () => {
    const built = message(
      { locale: "de" },
      { ...notice, outcome: "failed", automationName: "n".repeat(90) },
    );

    expect(built.body).toContain("Fehlgeschlagen");
    expect(built.title).toBe(`${"n".repeat(79)}…`);
  });
});

function build(
  options: {
    sender?: "none" | "unready" | "ready";
    registrations?: unknown[];
    valid?: boolean;
    token?: string | null;
  } = {},
): {
  push: PicaMobileAutomationPush;
  send: ReturnType<typeof vi.fn>;
} {
  const send = vi.fn(async () => ({ kind: "sent" }));
  const sender =
    options.sender === "none"
      ? null
      : { ready: async () => options.sender !== "unready", send };
  const optionsValue = stub<PicaMobileAutomationPushOptions>({
    registrations: {
      listActivated: async () => options.registrations ?? [registration()],
    },
    accounts: { isBindingValid: async () => options.valid ?? true },
    vault: {
      decrypt: () => (options.token === undefined ? "token" : options.token),
    },
    sender,
    instanceId: async () => "inst",
    ttlSeconds: 60,
  });

  return { push: new PicaMobileAutomationPush(optionsValue), send };
}

describe("PicaMobileAutomationPush", () => {
  beforeEach(() => {
    vi.mocked(logEvent).mockClear();
  });

  it("hands the push of a run to every valid device and logs it", async () => {
    const { push, send } = build();

    await push.notify("acc", notice);

    expect(send).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "pica_mobile.automation_push.handed_over",
        metadata: { runId: "run 1", userId: "acc", status: "sent" },
      }),
    );
  });

  it("does nothing without a ready sender", async () => {
    for (const sender of ["none", "unready"] as const) {
      const { push, send } = build({ sender });

      await push.notify("acc", notice);

      expect(send).not.toHaveBeenCalled();
    }
  });

  it("skips a device whose binding ended or whose token is unreadable", async () => {
    const ended = build({ valid: false });
    await ended.push.notify("acc", notice);
    expect(ended.send).not.toHaveBeenCalled();

    const unreadable = build({ token: null });
    await unreadable.push.notify("acc", notice);
    expect(unreadable.send).not.toHaveBeenCalled();
  });
});
