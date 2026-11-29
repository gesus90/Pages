import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { ScheduledAcpSession } from "./ScheduledAcpSession";
import { sessionDouble, sessionTurn } from "./AcpAdmissionGroupTestFixture";

import type {
  PlanSession,
  PlanSessionObserver,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";
import type { AcpSteerOutcome } from "@/backend/agents/acp/AcpChat";
import type { AcpResourceState } from "@/definition/AcpResource";
import type { AgentPlanExecutionInput } from "@/backend/service/agents/AgentPlanStepStart";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const input = {
  resourceContext: { stepId: "s1" },
} as unknown as AgentPlanExecutionInput;
const signal = new AbortController().signal;

interface LifecycleDouble {
  readonly transition: Mock<
    (state: AcpResourceState, stepId?: string) => Promise<void>
  >;
  readonly finish: Mock<(isConfirmed: boolean) => Promise<boolean>>;
  readonly settle: Mock<(error?: unknown) => Promise<boolean>>;
}

function observerOf(
  retired: Mock<NonNullable<PlanSessionObserver["retired"]>>,
): PlanSessionObserver {
  return { started: vi.fn(), identified: vi.fn(), retired };
}

function lifecycleOf(): LifecycleDouble {
  return {
    transition: vi.fn(() => Promise.resolve()),
    finish: vi.fn((isConfirmed: boolean) => Promise.resolve(isConfirmed)),
    settle: vi.fn(() => Promise.resolve(true)),
  };
}

function wrap(
  overrides: Partial<PlanSession> = {},
  lifecycle = lifecycleOf(),
  observer?: PlanSessionObserver,
): {
  readonly scheduled: ScheduledAcpSession;
  readonly lifecycle: LifecycleDouble;
  readonly session: PlanSession;
} {
  const session = sessionDouble(overrides);
  return {
    scheduled: new ScheduledAcpSession(session, lifecycle, observer),
    lifecycle,
    session,
  };
}

describe("ScheduledAcpSession delegation", () => {
  it("delegates pause, durability, detachment and detach", async () => {
    const setPaused = vi.fn(() => Promise.resolve());
    const detach = vi.fn();
    const { scheduled } = wrap({
      setPaused,
      detach,
      isDurable: true,
      isDetached: true,
    });
    await scheduled.setPaused(true);
    expect(setPaused).toHaveBeenCalledWith(true);
    expect(scheduled.isDurable).toBe(true);
    expect(scheduled.isDetached).toBe(true);
    scheduled.detach();
    expect(detach).toHaveBeenCalledOnce();
    await scheduled.turn;
  });

  it("copes with sessions lacking optional members", async () => {
    const { scheduled } = wrap();
    await expect(scheduled.setPaused(true)).rejects.toThrow(
      "Session pause unavailable",
    );
    expect(scheduled.isDurable).toBe(false);
    expect(scheduled.isDetached).toBe(false);
    scheduled.detach();
    expect(await scheduled.steer([])).toBe("inactive");
    expect(await scheduled.interrupt()).toBe(false);
    expect(await scheduled.cancelTool("n")).toBe(false);
    await expect(
      scheduled.next(input, signal, observerOf(vi.fn())),
    ).rejects.toBeInstanceOf(AgentError);
  });

  it("forwards interrupt and cancelTool until closing", async () => {
    const { scheduled } = wrap({
      interrupt: vi.fn(() => Promise.resolve(true)),
      cancelTool: vi.fn(() => Promise.resolve(true)),
    });
    expect(await scheduled.interrupt()).toBe(true);
    expect(await scheduled.cancelTool("n")).toBe(true);
    await scheduled.close();
    expect(await scheduled.interrupt()).toBe(false);
    expect(await scheduled.cancelTool("n")).toBe(false);
    expect(await scheduled.steer([])).toBe("inactive");
    expect(scheduled.isClosing).toBe(true);
  });
});

describe("ScheduledAcpSession turns", () => {
  it("goes idle after the first turn and runs the next turn", async () => {
    const next = vi.fn(() => Promise.resolve(sessionTurn()));
    const { scheduled, lifecycle } = wrap({ next });
    await scheduled.turn;
    expect(lifecycle.transition).toHaveBeenCalledWith("idle");
    await scheduled.next(input, signal, observerOf(vi.fn()));
    expect(lifecycle.transition).toHaveBeenCalledWith("running", "s1");
    expect(next).toHaveBeenCalledOnce();
  });

  it("refuses a next turn while working", async () => {
    const { scheduled } = wrap({ next: vi.fn() });
    await expect(
      scheduled.next(input, signal, observerOf(vi.fn())),
    ).rejects.toBeInstanceOf(AgentError);
  });

  it("refuses a next turn when closing began during the transition", async () => {
    const lifecycle = lifecycleOf();
    const next = vi.fn();
    const { scheduled } = wrap({ next }, lifecycle);
    await scheduled.turn;
    lifecycle.transition.mockImplementationOnce(() => {
      void scheduled.close();
      return Promise.resolve();
    });
    await expect(
      scheduled.next(input, signal, observerOf(vi.fn())),
    ).rejects.toBeInstanceOf(AgentError);
    expect(next).not.toHaveBeenCalled();
  });

  it("does not go idle when the turn ends during closing", async () => {
    let finishTurn: () => void = () => undefined;
    const turn = new Promise<PlanSessionTurn>((resolve) => {
      finishTurn = () => resolve(sessionTurn());
    });
    const { scheduled, lifecycle } = wrap({ turn });
    void scheduled.close();
    finishTurn();
    await scheduled.turn;
    expect(lifecycle.transition).not.toHaveBeenCalledWith("idle");
  });

  it("marks running for an adapter-started steer and skips idle", async () => {
    const steer = vi.fn((): Promise<AcpSteerOutcome> =>
      Promise.resolve("startedNewTurn"),
    );
    const next = vi.fn(() => Promise.resolve(sessionTurn()));
    const { scheduled, lifecycle } = wrap({ steer, next });
    await scheduled.turn;
    expect(await scheduled.steer([])).toBe("startedNewTurn");
    expect(lifecycle.transition).toHaveBeenLastCalledWith("running");
    steer.mockResolvedValueOnce("injected");
    expect(await scheduled.steer([])).toBe("injected");
    lifecycle.transition.mockClear();
    steer.mockImplementationOnce(() => {
      void scheduled.close();
      return Promise.resolve("startedNewTurn");
    });
    await scheduled.steer([]);
    expect(lifecycle.transition).toHaveBeenCalledWith("closing");
    expect(lifecycle.transition).not.toHaveBeenCalledWith("running");
  });
});

describe("ScheduledAcpSession close", () => {
  it("closes once and confirms through the native result", async () => {
    const { scheduled, lifecycle, session } = wrap();
    const [first, second] = await Promise.all([
      scheduled.close(),
      scheduled.close(),
    ]);
    expect(first).toBe(second);
    expect(first.isConfirmed).toBe(true);
    expect(session.close).toHaveBeenCalledOnce();
    expect(lifecycle.finish).toHaveBeenCalledWith(true);
  });

  it("settles from evidence when the native closeout is unconfirmed", async () => {
    const lifecycle = lifecycleOf();
    const { scheduled } = wrap(
      {
        close: vi.fn(() =>
          Promise.resolve({
            exit: null,
            endedAt: "x",
            leftovers: 1,
            isConfirmed: false,
          }),
        ),
      },
      lifecycle,
    );
    expect((await scheduled.close()).isConfirmed).toBe(true);
    expect(lifecycle.settle).toHaveBeenCalledWith(undefined);
  });

  it("stays unconfirmed without a settle hook or after a failed settle", async () => {
    const closed = {
      exit: null,
      endedAt: "x",
      leftovers: 1,
      isConfirmed: false,
    };
    const withoutSettle = new ScheduledAcpSession(
      sessionDouble({ close: () => Promise.resolve(closed) }),
      {
        transition: vi.fn(() => Promise.resolve()),
        finish: vi.fn((value: boolean) => Promise.resolve(value)),
      },
    );
    expect((await withoutSettle.close()).isConfirmed).toBe(false);
    const failing = lifecycleOf();
    failing.settle.mockRejectedValue(new Error("proof"));
    const failed = wrap({ close: () => Promise.resolve(closed) }, failing);
    expect((await failed.scheduled.close()).isConfirmed).toBe(false);
  });

  it("finishes with the settle verdict and rethrows a native failure", async () => {
    const lifecycle = lifecycleOf();
    const { scheduled } = wrap(
      { close: () => Promise.reject(new Error("native")) },
      lifecycle,
    );
    await expect(scheduled.close()).rejects.toThrow("native");
    expect(lifecycle.settle).toHaveBeenCalledWith(expect.any(Error));
    expect(lifecycle.finish).toHaveBeenCalledWith(true);
  });
});

describe("ScheduledAcpSession termination", () => {
  it("retires on process exit and tells the observer", async () => {
    const retired = vi.fn();
    const { scheduled } = wrap(
      { terminated: Promise.resolve() },
      lifecycleOf(),
      observerOf(retired),
    );
    await vi.waitFor(() => expect(retired).toHaveBeenCalled());
    expect(retired.mock.calls[0]?.[1]).toBe("process_exit");
    expect(scheduled.isClosing).toBe(true);
  });

  it("reports an unconfirmed retirement when the close fails", async () => {
    const retired = vi.fn();
    wrap(
      {
        terminated: Promise.resolve(),
        close: () => Promise.reject(new Error("native")),
      },
      lifecycleOf(),
      observerOf(retired),
    );
    await vi.waitFor(() => expect(retired).toHaveBeenCalled());
    expect(retired.mock.calls[0]?.[0]).toMatchObject({ isConfirmed: false });
  });

  it("tolerates a failing close without an observer and an earlier close", async () => {
    const { scheduled } = wrap({
      terminated: Promise.resolve(),
      close: () => Promise.reject(new Error("native")),
    });
    await vi.waitFor(() => expect(scheduled.isClosing).toBe(true));
    const early = wrap({ terminated: Promise.resolve() });
    await early.scheduled.close();
    await vi.waitFor(() => expect(early.session.close).toHaveBeenCalledOnce());
  });

  it("does not retire a session that is already closing", async () => {
    let terminate: () => void = () => undefined;
    const terminated = new Promise<void>((resolve) => {
      terminate = resolve;
    });
    const retired = vi.fn();
    const { scheduled } = wrap(
      { terminated },
      lifecycleOf(),
      observerOf(retired),
    );
    await scheduled.close();
    terminate();
    await Promise.resolve();
    await Promise.resolve();
    expect(retired).not.toHaveBeenCalled();
  });
});
