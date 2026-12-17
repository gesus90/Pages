import { beforeEach, describe, expect, it, vi } from "vitest";

import { PagesPicaMobilePlans } from "./PagesPicaMobilePlans";

import type { Mock } from "vitest";
import type { PicaMobilePlanControl } from "./PicaMobilePlansProvider";
import type { PicaMobilePlansServices } from "./PagesPicaMobilePlans";

const mocks = vi.hoisted(() => ({ logEvent: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logEvent: mocks.logEvent }));
vi.mock("../PicaMobileRunMapping", () => ({
  toDashboardRun: (entry: { id: string }): unknown => ({ id: entry.id }),
}));
vi.mock("./PicaMobilePlanFlow", () => ({
  toPlanFlow: (): unknown => ({ state: "flow" }),
}));

function stub<T>(value: unknown): T {
  return value as T;
}

const session = { userId: "user", sessionToken: "token" };
const activeUser = { id: "user", isActive: true, mustChangePassword: false };

interface Setup {
  readonly provider: PagesPicaMobilePlans;
  readonly auth: { getAuthenticatedUser: ReturnType<typeof vi.fn> };
  readonly overview: {
    read: Mock<(...args: unknown[]) => Promise<unknown>>;
    readPlan: ReturnType<typeof vi.fn>;
  };
  readonly watch: ReturnType<typeof vi.fn>;
}

function setup(
  options: { control?: PicaMobilePlanControl; now?: () => number } = {},
): Setup {
  const auth = { getAuthenticatedUser: vi.fn(async () => activeUser) };
  const overview = {
    read: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => []),
    readPlan: vi.fn(),
  };
  const watch = vi.fn(() => vi.fn());
  const services = stub<PicaMobilePlansServices>({
    authService: auth,
    agentPlanOverviewService: overview,
  });

  return {
    provider: new PagesPicaMobilePlans({
      resolveServices: async () => services,
      observer: { watch },
      ...options,
    }),
    auth,
    overview,
    watch,
  };
}

beforeEach(() => {
  mocks.logEvent.mockClear();
});

describe("PagesPicaMobilePlans", () => {
  it("exposes the run control and follows the observer", () => {
    const control = stub<PicaMobilePlanControl>({});
    const held = setup({ control });
    const listener = vi.fn();

    held.provider.watch("user", listener);

    expect(held.provider.control).toBe(control);
    expect(held.watch).toHaveBeenCalledWith("user", listener);
    expect(setup().provider.control).toBeUndefined();
  });

  it("reads the rows of the account and drops plans the protocol cannot hold", async () => {
    const held = setup();
    held.overview.read.mockResolvedValue([
      { planId: "a", name: "A", projectId: "pr", projectName: "P", run: null },
      {
        planId: "x".repeat(300),
        name: "Long",
        projectId: "pr",
        projectName: "P",
        run: null,
      },
    ]);

    const outcome = await held.provider.open().readPlans(session, {
      withState: false,
    });

    expect(outcome).toEqual({
      kind: "ready",
      rows: [
        {
          id: "a",
          name: "A",
          projectId: "pr",
          projectName: "P",
          status: "idle",
        },
      ],
    });
    expect(mocks.logEvent).not.toHaveBeenCalled();
  });

  it("ends the session for an account that no longer holds", async () => {
    const held = setup();
    held.auth.getAuthenticatedUser.mockResolvedValue(null);
    const reader = held.provider.open();

    expect(await reader.readPlans(session, { withState: false })).toEqual({
      kind: "sessionEnded",
    });
    expect(await reader.readPlan(session, "p", { withFlow: false })).toEqual({
      kind: "sessionEnded",
    });
  });

  it("logs a slow read with its duration and row count", async () => {
    let now = 0;
    const held = setup({ now: () => now });
    held.overview.read.mockImplementation(async (): Promise<unknown> => {
      now = 500;
      return [];
    });

    await held.provider.open().readPlans(session, { withState: false });

    expect(mocks.logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
        metadata: { durationMilliseconds: 500, rowCount: 0 },
      }),
    );
  });

  it("uses the system clock by default", async () => {
    const held = new PagesPicaMobilePlans({
      resolveServices: async () =>
        stub<PicaMobilePlansServices>({
          authService: { getAuthenticatedUser: async () => activeUser },
          agentPlanOverviewService: { read: async () => [] },
        }),
      observer: { watch: vi.fn() },
    });

    expect(
      await held.open().readPlans(session, { withState: false }),
    ).toMatchObject({ kind: "ready" });
  });
});

describe("PagesPicaMobilePlans reading one plan", () => {
  it("reads one plan: gone, without a run and with a run", async () => {
    const held = setup();
    const reader = held.provider.open();

    held.overview.readPlan.mockResolvedValueOnce({ kind: "gone" });
    expect(await reader.readPlan(session, "p", { withFlow: false })).toEqual({
      kind: "ready",
      payload: { planId: "p", access: "gone" },
    });

    held.overview.readPlan.mockResolvedValueOnce({ kind: "ok", run: null });
    expect(await reader.readPlan(session, "p", { withFlow: false })).toEqual({
      kind: "ready",
      payload: { planId: "p", access: "ok", run: null },
    });

    held.overview.readPlan.mockResolvedValue({ kind: "ok", run: { id: "r" } });
    expect(await reader.readPlan(session, "p", { withFlow: false })).toEqual({
      kind: "ready",
      payload: { planId: "p", access: "ok", run: { id: "r" } },
    });
    expect(await reader.readPlan(session, "p", { withFlow: true })).toEqual({
      kind: "ready",
      payload: {
        planId: "p",
        access: "ok",
        run: { id: "r", flow: { state: "flow" } },
      },
    });
  });
});
