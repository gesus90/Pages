import { describe, expect, it } from "vitest";

import { buildPicaMobilePushMessage } from "./PicaMobilePushMessage";

import type {
  PicaMobilePushDetails,
  PicaMobilePushEvent,
  PicaMobilePushInput,
  PicaMobilePushStep,
} from "./PicaMobilePushMessage";

function event(
  overrides: Partial<PicaMobilePushEvent> = {},
): PicaMobilePushEvent {
  return {
    eventId: "event-1",
    accountId: "account",
    planId: "plan",
    runId: "run",
    type: "run_succeeded",
    seq: 4,
    occurredAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function details(
  overrides: Partial<PicaMobilePushDetails> = {},
): PicaMobilePushDetails {
  return {
    planName: "Plan",
    steps: [],
    stepCount: 0,
    reason: null,
    ...overrides,
  };
}

function input(
  overrides: Partial<PicaMobilePushInput> = {},
): PicaMobilePushInput {
  return {
    token: "token",
    instanceId: "instance",
    event: event(),
    locale: "en",
    details: null,
    ttlSeconds: 900,
    ...overrides,
  };
}

describe("buildPicaMobilePushMessage", () => {
  it("builds a generic push that names nothing", () => {
    const message = buildPicaMobilePushMessage(input());

    expect(message).toEqual({
      token: "token",
      title: "Agent plan completed successfully",
      body: "Unlock to view details.",
      data: {
        pica_v: "1",
        pica_event: "event-1",
        pica_instance: "instance",
        pica_account: "account",
        pica_type: "run_succeeded",
        pica_plan: "plan",
        pica_run: "run",
        pica_seq: "4",
        pica_at: "2026-01-01T00:00:00.000Z",
        tag: "event-1",
      },
      channelId: "pica-plan-results",
      tag: "event-1",
      ttlSeconds: 900,
    });
  });

  it("words the generic push in German", () => {
    const message = buildPicaMobilePushMessage(input({ locale: "de" }));

    expect(message.title).toBe("Agent-Plan erfolgreich abgeschlossen");
    expect(message.body).toBe("Zum Anzeigen der Details entsperren.");
  });

  it("falls back to the generic form when the plan name is empty after cleaning", () => {
    const message = buildPicaMobilePushMessage(
      input({ details: details({ planName: " \u0000\n " }) }),
    );

    expect(message.body).toBe("Unlock to view details.");
  });

  it("shows the plan name alone for a terminal event without reason", () => {
    const message = buildPicaMobilePushMessage(
      input({ details: details({ planName: "  My\n plan " }) }),
    );

    expect(message.title).toBe("Plan completed successfully");
    expect(message.body).toBe("My plan");
  });

  it("adds the reason of a failure and omits a missing one", () => {
    const failed = event({ type: "run_failed" });

    expect(
      buildPicaMobilePushMessage(
        input({ event: failed, details: details({ reason: "Disk full" }) }),
      ).body,
    ).toBe("Plan · Disk full");
    expect(
      buildPicaMobilePushMessage(input({ event: failed, details: details() }))
        .body,
    ).toBe("Plan");
  });

  it("names the started step of a progress push and replaces by run tag", () => {
    const started = event({ type: "step_started" });
    const message = buildPicaMobilePushMessage(
      input({
        event: started,
        details: details({
          steps: [{ number: 3, name: "Build" }],
          stepCount: 1,
        }),
      }),
    );

    expect(message.body).toBe("Plan · Step 3: Build");
    expect(message.tag).toBe("run:run:step");
    expect(message.data["tag"]).toBe("run:run:step");
    expect(message.channelId).toBe("pica-plan-steps");
    expect(message.title).toBe("Next step");
  });
});

describe("buildPicaMobilePushMessage continued steps", () => {
  it("describes a step by number only, by name only or not at all", () => {
    const started = event({ type: "step_started" });
    const bodyFor = (step: PicaMobilePushStep): string =>
      buildPicaMobilePushMessage(
        input({
          event: started,
          locale: "de",
          details: details({ steps: [step], stepCount: 1 }),
        }),
      ).body;

    expect(bodyFor({ number: 2, name: null })).toBe("Plan · Schritt 2");
    expect(bodyFor({ number: 2, name: "  " })).toBe("Plan · Schritt 2");
    expect(bodyFor({ number: null, name: "Only" })).toBe("Plan · Only");
    expect(bodyFor({ number: null, name: null })).toBe("Plan");
  });

  it("counts several started steps and handles a missing step", () => {
    const started = event({ type: "step_started" });
    const step = { number: 1, name: "A" };

    expect(
      buildPicaMobilePushMessage(
        input({
          event: started,
          details: details({ steps: [step, step], stepCount: 2 }),
        }),
      ).body,
    ).toBe("Plan · 2 steps started");
    expect(
      buildPicaMobilePushMessage(
        input({
          event: started,
          locale: "de",
          details: details({ steps: [], stepCount: 0 }),
        }),
      ).body,
    ).toBe("Plan");
  });
});

describe("buildPicaMobilePushMessage continued limits", () => {
  it("shortens long names to whole characters with an ellipsis", () => {
    const message = buildPicaMobilePushMessage(
      input({ details: details({ planName: "😀".repeat(100) }) }),
    );

    expect(Array.from(message.body)).toHaveLength(80);
    expect(message.body.endsWith("…")).toBe(true);
  });

  it("shortens a long body to 200 characters", () => {
    const message = buildPicaMobilePushMessage(
      input({
        event: event({ type: "run_failed" }),
        details: details({ planName: "p".repeat(80), reason: "r".repeat(300) }),
      }),
    );

    expect(Array.from(message.body)).toHaveLength(200);
  });

  it("sends the generic form when the detailed payload is too large", () => {
    const message = buildPicaMobilePushMessage(
      input({
        details: details({ planName: "Plan" }),
        event: event({ eventId: "e".repeat(3_600) }),
      }),
    );

    expect(message.body).toBe("Unlock to view details.");
  });
});
