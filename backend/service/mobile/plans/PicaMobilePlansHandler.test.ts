import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH } from "@/definition/PicaMobileProtocol";

import { PicaMobilePlansHandler } from "./PicaMobilePlansHandler";

import type {
  PicaMobilePlanRow,
  PicaMobilePlansPayload,
} from "@/definition/PicaMobileProtocol";
import type { Mock } from "vitest";
import type { PicaMobilePlansClientMessage } from "../PicaMobileMessages";
import type {
  PicaMobilePlanControl,
  PicaMobilePlansProvider,
} from "./PicaMobilePlansProvider";
import type { PicaMobilePlansHost } from "./PicaMobilePlansHandler";

const mocks = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => mocks);

const session = { userId: "user", sessionToken: "token" };

function stub<T>(value: unknown): T {
  return value as T;
}

function row(
  id: string,
  overrides: Partial<PicaMobilePlanRow> = {},
): PicaMobilePlanRow {
  return { id, name: id, status: "idle", ...overrides };
}

type AsyncMock = Mock<(...args: unknown[]) => Promise<unknown>>;

function asyncMock(implementation: () => unknown): AsyncMock {
  return vi.fn<(...args: unknown[]) => Promise<unknown>>(async () =>
    implementation(),
  );
}

interface Frame {
  requestId: string | null;
  type: string;
  payload: PicaMobilePlansPayload & Record<string, unknown>;
}

interface Setup {
  readonly handler: PicaMobilePlansHandler;
  readonly host: Record<keyof PicaMobilePlansHost, ReturnType<typeof vi.fn>>;
  readonly reader: Record<"readPlans" | "readPlan", AsyncMock>;
  readonly control: AsyncMock;
  readonly watch: ReturnType<typeof vi.fn>;
  readonly unwatch: ReturnType<typeof vi.fn>;
  readonly frames: () => Frame[];
  /** Fires the run observer and runs the read it queues. */
  readonly change: () => Promise<void>;
}

function setup(
  options: { withControl?: boolean; readsTeamRuns?: boolean } = {},
): Setup {
  const host = {
    session: vi.fn(() => session),
    isOpen: vi.fn(() => true),
    send: vi.fn<(frame: string) => boolean>(() => true),
    reject: vi.fn(),
    rejectUnauthenticated: vi.fn(),
    acknowledge: vi.fn(),
    endSession: vi.fn(),
    reportFailure: vi.fn(),
    enqueue: vi.fn(),
  };
  const reader = {
    readPlans: asyncMock(() => ({ kind: "ready", rows: [row("a")] })),
    readPlan: asyncMock(() => ({
      kind: "ready",
      payload: { planId: "p", access: "gone" },
    })),
  };
  const control = asyncMock(() => undefined);
  const unwatch = vi.fn();
  let listener: () => void = () => undefined;
  const watch = vi.fn((userId: string, next: () => void) => {
    listener = next;
    return unwatch;
  });
  const provider = stub<PicaMobilePlansProvider>({
    open: () => reader,
    watch,
    ...(options.withControl === false ? {} : { control: { control } }),
    ...(options.readsTeamRuns === true ? { readsTeamRuns: true } : {}),
  });

  return {
    handler: new PicaMobilePlansHandler(
      provider,
      stub<PicaMobilePlansHost>(host),
    ),
    host,
    reader,
    control,
    watch,
    unwatch,
    frames: () =>
      host.send.mock.calls.map(([frame]) => JSON.parse(String(frame))),
    change: async () => {
      listener();
      await vi.advanceTimersByTimeAsync(300);
      const task = host.enqueue.mock.calls.at(-1)?.[0] as () => Promise<void>;
      await task();
    },
  };
}

function sync(
  since: number | null,
  flow?: boolean,
): PicaMobilePlansClientMessage {
  return stub<PicaMobilePlansClientMessage>({
    type: "plans_sync",
    requestId: "r1",
    payload: { since, ...(flow === undefined ? {} : { flow }) },
  });
}

function getPlan(flow?: boolean): PicaMobilePlansClientMessage {
  return stub<PicaMobilePlansClientMessage>({
    type: "plan_get",
    requestId: "r2",
    payload: { planId: "p", ...(flow === undefined ? {} : { flow }) },
  });
}

function getRun(): PicaMobilePlansClientMessage {
  return stub<PicaMobilePlansClientMessage>({
    type: "plan_get",
    requestId: "r4",
    payload: { planId: "p", runId: "run" },
  });
}

function controlMessage(): PicaMobilePlansClientMessage {
  return stub<PicaMobilePlansClientMessage>({
    type: "plan_run_control",
    requestId: "r3",
    payload: { planId: "p", runId: "run", action: "pause" },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.logCaughtError.mockClear();
  mocks.logEvent.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PicaMobilePlansHandler team runs", () => {
  it("refuses a named run without plans.team.v1", async () => {
    const held = setup();

    await held.handler.handle(getRun());

    expect(held.host.reject).toHaveBeenCalledWith({
      code: "invalid_message",
      message: 'The extension "plans.team.v1" is not available.',
      requestId: "r4",
    });
    expect(held.reader.readPlan).not.toHaveBeenCalled();
  });

  it("reads the named run when plans.team.v1 is offered", async () => {
    const held = setup({ readsTeamRuns: true });

    await held.handler.handle(getRun());

    expect(held.host.reject).not.toHaveBeenCalled();
    expect(held.reader.readPlan).toHaveBeenCalledWith(session, "p", {
      withFlow: false,
      runId: "run",
    });
  });
});

describe("PicaMobilePlansHandler requests", () => {
  it("ignores a request behind a closed connection", async () => {
    const held = setup();
    held.host.isOpen.mockReturnValue(false);

    await held.handler.handle(sync(null));

    expect(held.host.reject).not.toHaveBeenCalled();
    expect(held.reader.readPlans).not.toHaveBeenCalled();
  });

  it("answers an unknown type without a provider or run control", async () => {
    const host = {
      isOpen: () => true,
      reject: vi.fn(),
    };
    const withoutProvider = new PicaMobilePlansHandler(
      undefined,
      stub<PicaMobilePlansHost>(host),
    );
    await withoutProvider.handle(sync(null));
    expect(host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type", requestId: "r1" }),
    );

    const held = setup({ withControl: false });
    await held.handler.handle(controlMessage());
    expect(held.host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type", requestId: "r3" }),
    );
  });

  it("rejects an unauthenticated request", async () => {
    const held = setup();
    held.host.session.mockReturnValue(null);

    await held.handler.handle(sync(null));

    expect(held.host.rejectUnauthenticated).toHaveBeenCalledWith("r1");
  });

  it("reports a failure and keeps going", async () => {
    const held = setup();
    held.reader.readPlans.mockRejectedValue(new Error("down"));

    await held.handler.handle(sync(null));

    expect(mocks.logCaughtError).toHaveBeenCalled();
    expect(held.host.reportFailure).toHaveBeenCalledWith(
      "r1",
      expect.any(Error),
    );
  });
});

describe("PicaMobilePlansHandler sync", () => {
  it("answers a first sync in full and follows the account once", async () => {
    const held = setup();

    await held.handler.handle(sync(null));
    await held.handler.handle(sync(1));

    expect(held.frames()[0]).toMatchObject({
      requestId: "r1",
      type: "plans",
      payload: { seq: 1, full: true, plans: [row("a")] },
    });
    expect(held.watch).toHaveBeenCalledTimes(1);
    expect(held.watch).toHaveBeenCalledWith("user", expect.any(Function));
    expect(held.host.acknowledge).toHaveBeenCalledTimes(2);
  });

  it("answers an unchanged sync with the sequence number only", async () => {
    const held = setup();

    await held.handler.handle(sync(null));
    await held.handler.handle(sync(1));

    expect(held.frames()[1]?.payload).toEqual({ seq: 1 });
  });

  it("answers a sync with the changed and removed rows", async () => {
    const held = setup();
    held.reader.readPlans.mockResolvedValueOnce({
      kind: "ready",
      rows: [row("a"), row("b")],
    });
    await held.handler.handle(sync(null));
    held.reader.readPlans.mockResolvedValueOnce({
      kind: "ready",
      rows: [row("a", { status: "paused" }), row("c")],
    });
    await held.handler.handle(sync(1));
    held.reader.readPlans.mockResolvedValueOnce({
      kind: "ready",
      rows: [row("a", { status: "paused" })],
    });
    await held.handler.handle(sync(2));
    held.reader.readPlans.mockResolvedValueOnce({
      kind: "ready",
      rows: [row("a", { status: "paused" }), row("z")],
    });
    await held.handler.handle(sync(3));

    const [, second, third, fourth] = held
      .frames()
      .map((frame) => frame.payload);
    expect(second).toMatchObject({
      seq: 2,
      plans: [{ id: "a", status: "paused" }, row("c")],
      removed: ["b"],
    });
    expect(third).toMatchObject({ seq: 3, removed: ["c"] });
    expect(third).not.toHaveProperty("plans");
    expect(fourth).toMatchObject({ seq: 4, plans: [row("z")] });
    expect(fourth).not.toHaveProperty("removed");
  });

  it("answers a sync in full when the number does not match", async () => {
    const held = setup();

    await held.handler.handle(sync(null));
    await held.handler.handle(sync(99));

    expect(held.frames()[1]?.payload).toMatchObject({ seq: 2, full: true });
  });

  it("asks for the state of the rows when flow is requested", async () => {
    const held = setup();

    await held.handler.handle(sync(null, true));

    expect(held.reader.readPlans).toHaveBeenCalledWith(session, {
      withState: true,
    });
  });
});

describe("PicaMobilePlansHandler sync outcomes", () => {
  it("ends the session when the reader says so", async () => {
    const held = setup();
    held.reader.readPlans.mockResolvedValue({ kind: "sessionEnded" });

    await held.handler.handle(sync(null));

    expect(held.host.endSession).toHaveBeenCalledWith("r1");
    expect(held.watch).not.toHaveBeenCalled();
  });

  it("sends nothing when the connection closed during the read", async () => {
    const held = setup();
    held.reader.readPlans.mockImplementation(async (): Promise<unknown> => {
      held.host.isOpen.mockReturnValue(false);
      return { kind: "ready", rows: [] };
    });

    await held.handler.handle(sync(null));

    expect(held.host.send).not.toHaveBeenCalled();
  });

  it("does not commit rows the socket refused", async () => {
    const held = setup();
    held.host.send.mockReturnValueOnce(false);

    await held.handler.handle(sync(null));
    await held.handler.handle(sync(0));

    expect(held.frames()[1]?.payload).toMatchObject({
      seq: 1,
      plans: [row("a")],
    });
  });

  it("drops the rows of the lowest order until the frame fits", async () => {
    const held = setup();
    const long = "x".repeat(2_000);
    held.reader.readPlans.mockResolvedValue({
      kind: "ready",
      rows: Array.from({ length: 200 }, (_, index) =>
        row(`p${String(index).padStart(3, "0")}`, { name: long }),
      ),
    });

    await held.handler.handle(sync(null));

    const frame = held.host.send.mock.calls[0]?.[0] as string;
    expect(frame.length).toBeLessThanOrEqual(
      PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH,
    );
    expect(held.frames()[0]?.payload.plans?.length).toBeLessThan(200);
  });

  it("sends an empty list when even one row does not fit", async () => {
    const held = setup();
    held.reader.readPlans.mockResolvedValue({
      kind: "ready",
      rows: [
        row("a", { name: "x".repeat(PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH) }),
      ],
    });

    await held.handler.handle(sync(null));

    expect(held.frames()[0]?.payload.plans).toEqual([]);
  });
});

describe("PicaMobilePlansHandler plans and control", () => {
  it("answers a plan read", async () => {
    const held = setup();

    await held.handler.handle(getPlan(true));
    await held.handler.handle(getPlan());

    expect(held.reader.readPlan).toHaveBeenNthCalledWith(1, session, "p", {
      withFlow: true,
    });
    expect(held.reader.readPlan).toHaveBeenNthCalledWith(2, session, "p", {
      withFlow: false,
    });
    expect(held.frames()[0]).toMatchObject({
      requestId: "r2",
      type: "plan",
      payload: { planId: "p", access: "gone" },
    });
  });

  it("ends the session or stays quiet after a plan read", async () => {
    const held = setup();
    held.reader.readPlan.mockResolvedValueOnce({ kind: "sessionEnded" });
    await held.handler.handle(getPlan());
    expect(held.host.endSession).toHaveBeenCalledWith("r2");

    held.reader.readPlan.mockImplementationOnce(async (): Promise<unknown> => {
      held.host.isOpen.mockReturnValue(false);
      return { kind: "sessionEnded" };
    });
    await held.handler.handle(getPlan());
    expect(held.host.endSession).toHaveBeenCalledTimes(1);
  });

  it("rejects a plan that cannot be delivered", async () => {
    const held = setup();
    held.reader.readPlan.mockResolvedValue({
      kind: "ready",
      payload: {
        planId: "x".repeat(PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH),
        access: "gone",
      },
    });

    await held.handler.handle(getPlan());

    expect(mocks.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "pica_mobile.plan.too_large" }),
    );
    expect(held.host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "server_unavailable", requestId: "r2" }),
    );
  });

  it("answers a controlled run and reads the rows right after", async () => {
    const held = setup();
    held.control.mockResolvedValue({
      kind: "controlled",
      payload: { planId: "p", runId: "run" },
    });

    await held.handler.handle(controlMessage());
    expect(held.frames()[0]).toMatchObject({ type: "plan_run_controlled" });
    expect(held.host.enqueue).not.toHaveBeenCalled();

    await held.handler.handle(sync(null));
    await held.handler.handle(controlMessage());
    await vi.advanceTimersByTimeAsync(300);
    expect(held.host.enqueue).toHaveBeenCalledTimes(1);
  });
});

describe("PicaMobilePlansHandler control answers", () => {
  it("passes on refusals and the end of the session", async () => {
    const held = setup();

    held.control.mockResolvedValueOnce({
      kind: "refused",
      code: "conflict",
      message: "changed",
      currentRevision: 3,
    });
    await held.handler.handle(controlMessage());
    held.control.mockResolvedValueOnce({
      kind: "refused",
      code: "forbidden",
      message: "no",
    });
    await held.handler.handle(controlMessage());
    held.control.mockResolvedValueOnce({ kind: "sessionEnded" });
    await held.handler.handle(controlMessage());

    expect(held.host.reject).toHaveBeenNthCalledWith(1, {
      code: "conflict",
      message: "changed",
      requestId: "r3",
      currentRevision: 3,
    });
    expect(held.host.reject).toHaveBeenNthCalledWith(2, {
      code: "forbidden",
      message: "no",
      requestId: "r3",
    });
    expect(held.host.endSession).toHaveBeenCalledWith("r3");
  });

  it("drops the answer of a control that outlived the connection", async () => {
    const held = setup();
    held.control.mockImplementation(async (): Promise<unknown> => {
      held.host.isOpen.mockReturnValue(false);
      return { kind: "sessionEnded" };
    });

    await held.handler.handle(controlMessage());

    expect(held.host.endSession).not.toHaveBeenCalled();
  });

  it("ignores a control message when the provider lost its control", async () => {
    const held = setup();
    const control = stub<PicaMobilePlanControl>({ control: vi.fn() });
    let isPresent = true;
    const provider = stub<PicaMobilePlansProvider>({
      open: () => held.reader,
      get control() {
        const result = isPresent ? control : undefined;
        isPresent = false;
        return result;
      },
    });
    const handler = new PicaMobilePlansHandler(
      provider,
      stub<PicaMobilePlansHost>(held.host),
    );

    await handler.handle(controlMessage());

    expect(held.host.reject).not.toHaveBeenCalled();
    expect(held.host.send).not.toHaveBeenCalled();
  });
});

describe("PicaMobilePlansHandler pushes", () => {
  it("sends a change that follows a run write", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    held.reader.readPlans.mockResolvedValue({
      kind: "ready",
      rows: [row("a", { status: "paused" })],
    });

    await held.change();

    expect(held.frames()[1]).toMatchObject({
      requestId: null,
      payload: { seq: 2, plans: [{ id: "a", status: "paused" }] },
    });
  });

  it("bundles writes and keeps at most one read waiting", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    const listener = held.watch.mock.calls[0]?.[1] as () => void;

    listener();
    listener();
    await vi.advanceTimersByTimeAsync(300);
    listener();
    await vi.advanceTimersByTimeAsync(300);

    expect(held.host.enqueue).toHaveBeenCalledTimes(1);
  });

  it("sends nothing for a change without a difference", async () => {
    const held = setup();
    await held.handler.handle(sync(null));

    await held.change();

    expect(held.host.send).toHaveBeenCalledTimes(1);
  });
});

describe("PicaMobilePlansHandler push failures", () => {
  it("does not commit a push the socket refused", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    held.reader.readPlans.mockResolvedValue({ kind: "ready", rows: [] });
    held.host.send.mockReturnValueOnce(false);
    await held.change();

    await held.change();

    expect(held.frames()[2]?.payload).toMatchObject({ seq: 2, removed: ["a"] });
  });

  it("ends the session when a push finds it over", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    held.reader.readPlans.mockResolvedValue({ kind: "sessionEnded" });

    await held.change();

    expect(held.host.endSession).toHaveBeenCalledWith(null);
  });

  it("logs a failed push read and sends nothing", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    held.reader.readPlans.mockRejectedValue(new Error("down"));

    await held.change();

    expect(mocks.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "pica_mobile.plans.push_failed" }),
    );
    expect(held.host.send).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the connection closed or lost its session", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    held.host.isOpen.mockReturnValue(false);
    await held.change();

    const anonymous = setup();
    await anonymous.handler.handle(sync(null));
    anonymous.host.session.mockReturnValue(null);
    await anonymous.change();

    expect(held.reader.readPlans).toHaveBeenCalledTimes(1);
    expect(anonymous.reader.readPlans).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the connection closes during the push read", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    held.reader.readPlans.mockImplementation(async (): Promise<unknown> => {
      held.host.isOpen.mockReturnValue(false);
      return { kind: "sessionEnded" };
    });

    await held.change();

    expect(held.host.endSession).not.toHaveBeenCalled();
  });

  it("stops following and drops a pending push", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    const listener = held.watch.mock.calls[0]?.[1] as () => void;

    listener();
    held.handler.stop();
    held.handler.stop();
    listener();
    await vi.advanceTimersByTimeAsync(300);

    expect(held.unwatch).toHaveBeenCalledTimes(1);
    expect(held.host.enqueue).not.toHaveBeenCalled();
  });

  it("drops a push that is queued when the handler stops", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    const listener = held.watch.mock.calls[0]?.[1] as () => void;
    listener();
    await vi.advanceTimersByTimeAsync(300);
    held.handler.stop();
    const task = held.host.enqueue.mock.calls[0]?.[0] as () => Promise<void>;

    await task();

    expect(held.reader.readPlans).toHaveBeenCalledTimes(1);
  });

  it("does not queue when the handler stopped while the timer ran", async () => {
    const held = setup();
    await held.handler.handle(sync(null));
    const listener = held.watch.mock.calls[0]?.[1] as () => void;

    listener();
    held.handler.stop();
    await vi.advanceTimersByTimeAsync(300);

    expect(held.host.enqueue).not.toHaveBeenCalled();
  });
});
