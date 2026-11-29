import { beforeEach, describe, expect, it, vi } from "vitest";

import { PicaMobileNotificationEventReader } from "./PicaMobileNotificationEventReader";

const frame = vi.hoisted(() => ({ length: 16_384 }));

vi.mock(
  import("@/definition/PicaMobileNotifications"),
  async (importOriginal) => {
    const actual = await importOriginal();

    return new Proxy(actual, {
      get: (target, property, receiver) =>
        property === "PICA_MOBILE_MAXIMUM_NOTIFICATION_FRAME_LENGTH"
          ? frame.length
          : Reflect.get(target, property, receiver),
    });
  },
);

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

/** An asymmetric matcher; its `any` result is hidden behind `unknown`. */
function pattern(expression: RegExp): unknown {
  return expect.stringMatching(expression);
}

function stored(overrides: Record<string, unknown> = {}): unknown {
  return {
    eventId: "ev",
    accountId: "acc",
    runId: "run",
    seq: 3,
    type: "run_succeeded",
    occurredAt: "2026-01-01T00:00:00.000Z",
    steps: null,
    stepCount: null,
    reason: null,
    ...overrides,
  };
}

function storedStep(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    instanceId: "s1",
    stepId: "s1",
    loopId: null,
    number: 1,
    attempt: 1,
    iteration: null,
    ...overrides,
  };
}

function granted(overrides: Record<string, unknown> = {}): unknown {
  return {
    status: "granted",
    relation: "starter",
    plan: { id: "plan", name: " Release " },
    run: {
      status: "running",
      steps: [
        { id: "s1", name: " Build " },
        { id: "s2", name: "   " },
      ],
      loops: [],
    },
    ...overrides,
  };
}

function reader(
  event: unknown,
  access: unknown = granted(),
): PicaMobileNotificationEventReader {
  return new PicaMobileNotificationEventReader(
    stub({ find: vi.fn(async () => event) }),
    stub({ read: vi.fn(async () => access) }),
  );
}

beforeEach(() => {
  frame.length = 16_384;
});

describe("PicaMobileNotificationEventReader", () => {
  it("answers gone for a missing event or one of another account", async () => {
    expect(await reader(null).read("acc", "ev")).toEqual({
      eventId: "ev",
      access: "gone",
    });
    expect(await reader(stored()).read("other", "ev")).toEqual({
      eventId: "ev",
      access: "gone",
    });
  });

  it("answers gone or forbidden when the run is not granted", async () => {
    expect(
      await reader(stored(), { status: "gone" }).read("acc", "ev"),
    ).toEqual({ eventId: "ev", access: "gone" });
    expect(
      await reader(stored(), { status: "denied" }).read("acc", "ev"),
    ).toEqual({ eventId: "ev", access: "forbidden" });
  });

  it("reads the current facts of an ended run", async () => {
    expect(await reader(stored()).read("acc", "ev")).toEqual({
      eventId: "ev",
      access: "ok",
      event: {
        type: "run_succeeded",
        occurredAt: "2026-01-01T00:00:00.000Z",
        seq: 3,
        plan: { id: "plan", name: "Release" },
        run: { id: "run", status: "running" },
      },
    });
  });

  it("marks team events, names a blank plan by id and maps the closeout state", async () => {
    const payload = await reader(
      stored(),
      granted({
        relation: "team",
        plan: { id: "plan", name: "  " },
        run: { status: "work_done_closeout_open", steps: [], loops: [] },
      }),
    ).read("acc", "ev");

    expect(payload).toMatchObject({
      event: {
        scope: "team",
        plan: { name: "plan" },
        run: { status: "failed" },
      },
    });
  });

  it("includes and shortens the reason of a failed run", async () => {
    const failed = await reader(
      stored({ type: "run_failed", reason: "r".repeat(300) }),
    ).read("acc", "ev");
    const none = await reader(
      stored({ type: "run_failed", reason: null }),
    ).read("acc", "ev");

    expect(failed).toMatchObject({
      event: { reason: "r".repeat(200) },
    });
    expect(none).toMatchObject({ event: { reason: null } });
  });

  it("names the steps of a start event", async () => {
    const payload = await reader(
      stored({
        type: "step_started",
        steps: [
          storedStep(),
          storedStep({
            instanceId: "s2",
            stepId: "s2",
            number: null,
            attempt: 0,
          }),
          storedStep({ instanceId: "s 3", stepId: "gone" }),
          storedStep({ instanceId: "x".repeat(250), stepId: "s1" }),
        ],
        stepCount: 5000,
      }),
    ).read("acc", "ev");

    expect(payload).toMatchObject({
      access: "ok",
      event: {
        stepCount: 1000,
        steps: [
          { instanceId: "s1", number: 1, name: "Build", attempt: 1 },
          { instanceId: "s2", number: null, name: null, attempt: 1 },
          {
            instanceId: pattern(/^si-[0-9a-f]{32}$/u),
            name: null,
          },
          { instanceId: pattern(/^si-/u), name: "Build" },
        ],
      },
    });
  });
});

describe("PicaMobileNotificationEventReader (2)", () => {
  it("counts at least the listed steps and reads loop member names", async () => {
    const access = granted({
      run: {
        status: "running",
        steps: [],
        loops: [
          {
            id: "loop",
            iterations: [{ number: 2, nodes: [{ id: "m", name: "Member" }] }],
          },
        ],
      },
    });
    const payload = await reader(
      stored({
        type: "step_started",
        steps: [
          storedStep({
            instanceId: "loop:m:2",
            stepId: "m",
            loopId: "loop",
            iteration: 2,
          }),
        ],
        stepCount: null,
      }),
      access,
    ).read("acc", "ev");

    expect(payload).toMatchObject({
      event: { stepCount: 1, steps: [{ name: "Member", iteration: 2 }] },
    });
  });

  it("answers gone for a start event without steps", async () => {
    const payload = await reader(
      stored({ type: "step_started", steps: null }),
    ).read("acc", "ev");

    expect(payload).toEqual({ eventId: "ev", access: "gone" });
  });

  it("limits the steps of one event", async () => {
    const steps = Array.from({ length: 30 }, (_, index) =>
      storedStep({ instanceId: `i${index}` }),
    );
    const payload = await reader(stored({ type: "step_started", steps })).read(
      "acc",
      "ev",
    );

    expect(
      payload.access === "ok" ? payload.event.steps : undefined,
    ).toHaveLength(20);
  });

  it("cuts a name inside a surrogate pair without splitting it", async () => {
    const name = `${"a".repeat(499)}😀`;
    const payload = await reader(
      stored({ type: "step_started", steps: [storedStep()] }),
      granted({
        run: { status: "running", steps: [{ id: "s1", name }], loops: [] },
      }),
    ).read("acc", "ev");

    expect(
      payload.access === "ok" ? payload.event.steps?.[0]?.name : undefined,
    ).toBe("a".repeat(499));
  });

  it("drops steps from the end, then shortens names, to fit the frame", async () => {
    frame.length = 1_256;
    const steps = Array.from({ length: 20 }, (_, index) =>
      storedStep({ instanceId: `i${index}`, stepId: `s${index}` }),
    );
    const payload = await reader(
      stored({ type: "step_started", steps, stepCount: 20 }),
      granted({
        run: {
          status: "running",
          steps: steps.map((step) => ({
            id: step.stepId,
            name: "n".repeat(60),
          })),
          loops: [],
        },
      }),
    ).read("acc", "ev");

    expect(payload.access).toBe("ok");
    if (payload.access === "ok") {
      expect(JSON.stringify(payload).length).toBeLessThanOrEqual(1_000);
      expect(payload.event.steps?.length).toBeLessThan(20);
      expect(payload.event.stepCount).toBe(20);
    }
  });
});

describe("PicaMobileNotificationEventReader (3)", () => {
  it("shortens names of a single oversized step and keeps null names", async () => {
    frame.length = 1_256;
    const longName = "n".repeat(500);
    const payload = await reader(
      stored({ type: "step_started", steps: [storedStep()] }),
      granted({
        plan: { id: "plan", name: longName },
        run: {
          status: "running",
          steps: [{ id: "s1", name: longName }],
          loops: [],
        },
      }),
    ).read("acc", "ev");

    expect(payload.access).toBe("ok");
    if (payload.access === "ok") {
      expect(payload.event.plan.name).toHaveLength(80);
      expect(payload.event.steps?.[0]?.name).toHaveLength(80);
    }
  });

  it("keeps a missing step name while shortening", async () => {
    frame.length = 1_256;
    const payload = await reader(
      stored({
        type: "step_started",
        steps: [storedStep({ stepId: "unknown", instanceId: "i".repeat(200) })],
      }),
      granted({ plan: { id: "q".repeat(150), name: "p".repeat(500) } }),
    ).read("acc", "ev");

    expect(
      payload.access === "ok" ? payload.event.steps?.[0]?.name : undefined,
    ).toBeNull();
    expect(
      payload.access === "ok" ? payload.event.plan.name : undefined,
    ).toHaveLength(80);
  });

  it("answers gone when even shortened names do not fit", async () => {
    frame.length = 1_256;
    const payload = await reader(
      stored({ type: "run_failed", reason: "r" }),
      granted({ plan: { id: "p".repeat(2_000), name: " " } }),
    ).read("acc", "ev");

    expect(payload).toEqual({ eventId: "ev", access: "gone" });
  });
});
