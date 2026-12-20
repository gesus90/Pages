import { describe, expect, it, vi } from "vitest";

import { PICA_MOBILE_MAXIMUM_DASHBOARD_FRAME_LENGTH as FRAME_LIMIT } from "@/definition/PicaMobileDashboard";

import { PicaMobileDashboardHandler } from "./PicaMobileDashboardHandler";

import type { Mocked } from "vitest";
import type { PicaMobileDashboardMessage } from "./PicaMobileDashboardHandler";
import type { PicaMobileDashboardProvider } from "./PicaMobileDashboardProvider";
import type { PicaMobilePlansHost } from "./plans/PicaMobilePlansHandler";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function stub<T>(value: unknown): T {
  return value as T;
}

const identity = { userId: "u1", sessionToken: "t" };

const dashboardRequest = stub<PicaMobileDashboardMessage>({
  type: "dashboard_get",
  requestId: "r1",
});
const avatarRequest = stub<PicaMobileDashboardMessage>({
  type: "avatar_get",
  requestId: "r2",
  payload: { version: "v1" },
});

function host(
  overrides: Partial<Mocked<PicaMobilePlansHost>> = {},
): Mocked<PicaMobilePlansHost> {
  const values = {
    session: vi.fn(() => identity),
    isOpen: vi.fn(() => true),
    send: vi.fn(() => true),
    reject: vi.fn(),
    rejectUnauthenticated: vi.fn(),
    acknowledge: vi.fn(),
    endSession: vi.fn(),
    reportFailure: vi.fn(),
    enqueue: vi.fn(),
    ...overrides,
  };

  return values;
}

function provider(
  overrides: Partial<PicaMobileDashboardProvider> = {},
): PicaMobileDashboardProvider {
  return {
    readDashboard: async () => ({ kind: "sessionEnded" }),
    readAvatar: async () => ({ kind: "sessionEnded" }),
    ...overrides,
  };
}

describe("PicaMobileDashboardHandler", () => {
  it("ignores a request on a closed connection", async () => {
    const connection = host({ isOpen: vi.fn(() => false) });

    await new PicaMobileDashboardHandler(provider(), connection).handle(
      dashboardRequest,
    );

    expect(connection.session).not.toHaveBeenCalled();
  });

  it("treats the request as unknown without a provider", async () => {
    const connection = host();

    await new PicaMobileDashboardHandler(undefined, connection).handle(
      dashboardRequest,
    );

    expect(connection.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "unknown_type", requestId: "r1" }),
    );
  });

  it("rejects an unauthenticated request", async () => {
    const connection = host({ session: vi.fn(() => null) });

    await new PicaMobileDashboardHandler(provider(), connection).handle(
      dashboardRequest,
    );

    expect(connection.rejectUnauthenticated).toHaveBeenCalledWith("r1");
  });

  it("sends the dashboard", async () => {
    const connection = host();
    const dashboard = { profile: {} };

    await new PicaMobileDashboardHandler(
      provider({
        readDashboard: async () => ({
          kind: "ready",
          dashboard: dashboard as never,
        }),
      }),
      connection,
    ).handle(dashboardRequest);

    expect(connection.acknowledge).toHaveBeenCalled();
    expect(connection.send).toHaveBeenCalledWith(
      expect.stringContaining('"requestId":"r1"'),
    );
  });

  it("ends the session when the dashboard read says so", async () => {
    const connection = host();

    await new PicaMobileDashboardHandler(provider(), connection).handle(
      dashboardRequest,
    );

    expect(connection.endSession).toHaveBeenCalledWith("r1");
  });

  it("drops a dashboard answer after the connection closed", async () => {
    const connection = host();

    connection.isOpen.mockReturnValueOnce(true).mockReturnValue(false);

    await new PicaMobileDashboardHandler(provider(), connection).handle(
      dashboardRequest,
    );

    expect(connection.endSession).not.toHaveBeenCalled();
    expect(connection.send).not.toHaveBeenCalled();
  });
});

describe("PicaMobileDashboardHandler avatars", () => {
  it("answers an avatar request in each outcome", async () => {
    const avatar = { version: "v1", mimeType: "image/png", data: "AA==" };
    const outcomes = [
      { kind: "ready", avatar },
      { kind: "notFound" },
      { kind: "sessionEnded" },
    ] as const;
    const connections = [];

    for (const outcome of outcomes) {
      const connection = host();
      const readAvatar = vi.fn(async () => outcome);

      await new PicaMobileDashboardHandler(
        provider({ readAvatar }),
        connection,
      ).handle(avatarRequest);

      expect(readAvatar).toHaveBeenCalledWith(identity, "v1");
      connections.push(connection);
    }

    expect(connections[0]?.send).toHaveBeenCalledWith(
      expect.stringContaining('"requestId":"r2"'),
    );
    expect(connections[1]?.reject).toHaveBeenCalledWith(
      expect.objectContaining({ code: "invalid_message", requestId: "r2" }),
    );
    expect(connections[2]?.endSession).toHaveBeenCalledWith("r2");
  });

  it("drops an avatar answer after the connection closed", async () => {
    const connection = host();

    connection.isOpen.mockReturnValueOnce(true).mockReturnValue(false);

    await new PicaMobileDashboardHandler(provider(), connection).handle(
      avatarRequest,
    );

    expect(connection.endSession).not.toHaveBeenCalled();
  });

  it("reports a failing provider", async () => {
    const connection = host();
    const failure = new Error("down");

    await new PicaMobileDashboardHandler(
      provider({
        readDashboard: async () => {
          throw failure;
        },
      }),
      connection,
    ).handle(dashboardRequest);

    expect(connection.reportFailure).toHaveBeenCalledWith("r1", failure);
  });
});

interface SentDashboard {
  readonly payload: {
    readonly projects: {
      readonly status: string;
      readonly items?: readonly Record<string, unknown>[];
    };
  };
}

function project(
  index: number,
  name: string,
  statuses?: readonly Record<string, unknown>[],
): Record<string, unknown> {
  return {
    id: `p${String(index)}`,
    name,
    icon: null,
    assigned: true,
    progress: null,
    ...(statuses === undefined ? {} : { statuses }),
  };
}

async function sendDashboard(dashboard: unknown): Promise<string> {
  const connection = host();

  await new PicaMobileDashboardHandler(
    provider({
      readDashboard: async () => ({
        kind: "ready",
        dashboard: dashboard as never,
      }),
    }),
    connection,
  ).handle(dashboardRequest);

  return String(connection.send.mock.calls[0]?.[0]);
}

function projectItems(frame: string): readonly Record<string, unknown>[] {
  return (JSON.parse(frame) as SentDashboard).payload.projects.items ?? [];
}

describe("PicaMobileDashboardHandler frame limit", () => {
  const long = "x".repeat(FRAME_LIMIT);
  const profile = { accountId: "a", displayName: "n", avatar: null };

  it("sends a dashboard that fits unchanged, with its statuses", async () => {
    const statuses = [{ key: "open", name: "Open", count: 1 }];
    const frame = await sendDashboard({
      profile,
      runs: { status: "ready", items: [] },
      projects: { status: "ready", items: [project(0, "A", statuses)] },
    });

    expect(projectItems(frame)[0]?.statuses).toEqual(statuses);
  });

  it("drops the status counts first", async () => {
    const statuses = Array.from({ length: 100 }, (_, index) => ({
      key: `k${String(index)}`,
      name: "n".repeat(100),
      count: 1,
    }));
    const projects = Array.from({ length: 30 }, (_, index) =>
      project(index, "P", statuses),
    );
    const frame = await sendDashboard({
      profile,
      runs: { status: "ready", items: [] },
      projects: { status: "ready", items: projects },
    });

    expect(projectItems(frame)).toHaveLength(30);
    expect(projectItems(frame)[0]).not.toHaveProperty("statuses");
  });

  it("then halves the projects until the frame fits", async () => {
    const projects = Array.from({ length: 10 }, (_, index) =>
      project(index, "x".repeat(40_000)),
    );
    const frame = await sendDashboard({
      profile,
      runs: { status: "ready", items: [] },
      projects: { status: "ready", items: projects },
    });

    expect(projectItems(frame)).toHaveLength(5);
    expect(frame.length).toBeLessThanOrEqual(FRAME_LIMIT);
  });

  it("ends with no project when even a bare dashboard is too long", async () => {
    const frame = await sendDashboard({
      profile: { ...profile, displayName: long },
      runs: { status: "ready", items: [] },
      projects: { status: "ready", items: [project(0, "A"), project(1, "B")] },
    });

    expect(projectItems(frame)).toEqual([]);
  });

  it("sends a dashboard without projects as it is", async () => {
    for (const status of ["forbidden", "error"]) {
      const frame = await sendDashboard({
        profile: { ...profile, displayName: long },
        runs: { status: "ready", items: [] },
        projects: { status },
      });

      expect((JSON.parse(frame) as SentDashboard).payload.projects).toEqual({
        status,
      });
    }
  });
});
