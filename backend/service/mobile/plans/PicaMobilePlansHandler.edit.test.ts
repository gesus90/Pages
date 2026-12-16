import { describe, expect, it, vi } from "vitest";

import { PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH } from "@/definition/PicaMobileProtocol";

import { PicaMobilePlansHandler } from "./PicaMobilePlansHandler";

import type { Mock } from "vitest";
import type { PicaMobilePlansProvider } from "./PicaMobilePlansProvider";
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

type AsyncMock = Mock<(...args: unknown[]) => Promise<unknown>>;

function asyncMock(implementation: () => unknown): AsyncMock {
  return vi.fn<(...args: unknown[]) => Promise<unknown>>(async () =>
    implementation(),
  );
}

const request = stub<Parameters<PicaMobilePlansHandler["handleEdit"]>[0]>({
  type: "plan_edit_get",
  requestId: "e1",
  payload: { planId: "p" },
});

interface EditSetup {
  readonly handler: PicaMobilePlansHandler;
  readonly host: Record<keyof PicaMobilePlansHost, ReturnType<typeof vi.fn>>;
  readonly answer: AsyncMock;
}

function editing(result: unknown): EditSetup {
  const answer = asyncMock(() => result);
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
  const provider = stub<PicaMobilePlansProvider>({
    open: () => ({
      readPlans: async () => ({ kind: "ready", rows: [] }),
    }),
    watch: () => () => undefined,
    ...(result === null ? {} : { edit: { answer } }),
  });

  return {
    handler: new PicaMobilePlansHandler(
      provider,
      stub<PicaMobilePlansHost>(host),
    ),
    host,
    answer,
  };
}

function answered(
  type: string,
  payload: Record<string, unknown> = {},
): unknown {
  return { kind: "answered", answer: { type, payload } };
}

describe("PicaMobilePlansHandler plan editing", () => {
  it("ignores a closed connection and refuses without editing", async () => {
    const closed = editing(undefined);
    closed.host.isOpen.mockReturnValue(false);
    await closed.handler.handleEdit(request);
    expect(closed.answer).not.toHaveBeenCalled();

    const plain = editing(null);
    await plain.handler.handleEdit(request);
    expect(plain.host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type", requestId: "e1" }),
    );

    const anonymous = editing(undefined);
    anonymous.host.session.mockReturnValue(null);
    await anonymous.handler.handleEdit(request);
    expect(anonymous.host.rejectUnauthenticated).toHaveBeenCalledWith("e1");
  });

  it("sends the answer of the editor", async () => {
    const held = editing(answered("plan_edit", { planId: "p" }));

    await held.handler.handleEdit(request);

    expect(held.host.acknowledge).toHaveBeenCalled();
    expect(JSON.parse(String(held.host.send.mock.calls[0]?.[0]))).toMatchObject(
      {
        requestId: "e1",
        type: "plan_edit",
        payload: { planId: "p" },
      },
    );
  });

  it("reports a failure, an ended session and a closed connection", async () => {
    const failing = editing(undefined);
    failing.answer.mockRejectedValue(new Error("down"));
    await failing.handler.handleEdit(request);
    expect(failing.host.reportFailure).toHaveBeenCalledWith(
      "e1",
      expect.any(Error),
    );

    const ended = editing({ kind: "sessionEnded" });
    await ended.handler.handleEdit(request);
    expect(ended.host.endSession).toHaveBeenCalledWith("e1");

    const closed = editing(undefined);
    closed.answer.mockImplementation(async (): Promise<unknown> => {
      closed.host.isOpen.mockReturnValue(false);
      return { kind: "sessionEnded" };
    });
    await closed.handler.handleEdit(request);
    expect(closed.host.endSession).not.toHaveBeenCalled();
  });

  it("refuses an answer beyond the frame limit", async () => {
    const held = editing(
      answered("plan_edit", {
        name: "x".repeat(PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH),
      }),
    );

    await held.handler.handleEdit(request);

    expect(held.host.send).not.toHaveBeenCalled();
    expect(held.host.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "server_unavailable" }),
    );
    expect(mocks.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "pica_mobile.plan_edit.too_large" }),
    );
  });
});

describe("PicaMobilePlansHandler plan editing limits", () => {
  it("passes a refusal on with its details", async () => {
    const refusal = {
      kind: "refused",
      code: "conflict",
      message: "changed",
    };
    const bare = editing(refusal);
    await bare.handler.handleEdit(request);
    expect(bare.host.reject).toHaveBeenCalledWith({
      code: "conflict",
      message: "changed",
      requestId: "e1",
    });

    const detailed = editing({
      ...refusal,
      currentRevision: 4,
      details: { reason: "why", plan: { planId: "p" } },
    });
    await detailed.handler.handleEdit(request);
    expect(detailed.host.reject).toHaveBeenCalledWith({
      code: "conflict",
      message: "changed",
      requestId: "e1",
      currentRevision: 4,
      planEdit: { reason: "why", plan: { planId: "p" } },
    });
  });

  it("leaves out a plan too large for the frame", async () => {
    const held = editing({
      kind: "refused",
      code: "plan_locked",
      message: "locked",
      details: {
        plan: { name: "x".repeat(PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH) },
      },
    });

    await held.handler.handleEdit(request);

    expect(held.host.reject).toHaveBeenCalledWith({
      code: "plan_locked",
      message: "locked",
      requestId: "e1",
      planEdit: {},
    });
  });

  it("reads the rows again after a start once it follows runs", async () => {
    vi.useFakeTimers();
    const held = editing(answered("plan_started"));

    await held.handler.handleEdit(request);
    await vi.advanceTimersByTimeAsync(300);
    expect(held.host.enqueue).not.toHaveBeenCalled();

    await held.handler.handle(
      stub<Parameters<PicaMobilePlansHandler["handle"]>[0]>({
        type: "plans_sync",
        requestId: "r1",
        payload: { since: null },
      }),
    );
    await held.handler.handleEdit(request);
    await vi.advanceTimersByTimeAsync(300);
    expect(held.host.enqueue).toHaveBeenCalledTimes(1);
    held.handler.stop();
    vi.useRealTimers();
  });
});
