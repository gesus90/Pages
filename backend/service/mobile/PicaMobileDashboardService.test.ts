import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { ProjectAccessDeniedError } from "@/backend/error/ProjectErrors";
import { logCaughtError } from "@/backend/logging/Logger";

import { shrinkAvatarImage } from "./PicaMobileAvatarImage";
import {
  PagesPicaMobileDashboard,
  type PicaMobileDashboardServices,
} from "./PicaMobileDashboardService";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./PicaMobileAvatarImage", () => ({ shrinkAvatarImage: vi.fn() }));

const session = { userId: "u1", sessionToken: "t" };
const bytes = Buffer.from("stored image");
const digest = createHash("sha256").update(bytes).digest("hex");
const version = digest.slice(0, 32);

function user(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "u1",
    displayName: "Ada",
    isActive: true,
    mustChangePassword: false,
    ...overrides,
  };
}

interface Doubles {
  readonly currentUser: unknown;
  readonly runs: () => Promise<unknown[]>;
  readonly projects: () => Promise<unknown[]>;
  readonly userService: Record<string, unknown>;
}

function dashboard(overrides: Partial<Doubles> = {}): PagesPicaMobileDashboard {
  const doubles: Doubles = {
    currentUser: user(),
    runs: async () => [],
    projects: async () => [],
    userService: {},
    ...overrides,
  };
  const services = {
    authService: { getAuthenticatedUser: async () => doubles.currentUser },
    agentPlanActiveRunService: { list: doubles.runs },
    projectService: { findAssigned: doubles.projects },
    userService: doubles.userService,
  } as unknown as PicaMobileDashboardServices;

  return new PagesPicaMobileDashboard(async () => services);
}

const imageService = {
  getAvatarDigest: async () => ({ mimeType: "image/png", sha256: digest }),
  getAvatar: async () => ({ mimeType: "image/png", data: bytes }),
};
const imageUser = user({ avatarType: "image" });

beforeEach(() => {
  vi.mocked(logCaughtError).mockReset();
  vi.mocked(shrinkAvatarImage).mockReset();
  vi.mocked(shrinkAvatarImage).mockResolvedValue({
    mimeType: "image/png",
    data: Buffer.from("small"),
  });
});

describe("PagesPicaMobileDashboard.readDashboard", () => {
  it("ends the session when the account no longer holds", async () => {
    await expect(
      dashboard({ currentUser: null }).readDashboard(session),
    ).resolves.toEqual({ kind: "sessionEnded" });
  });

  it("reads profile, runs and projects", async () => {
    const entry = (goalCount: number): Record<string, unknown> => ({
      project: { id: "p", name: "Project", progress: 40 },
      goalCount,
      completedGoalCount: 1,
    });
    const outcome = await dashboard({
      currentUser: imageUser,
      userService: imageService,
      runs: async () => [
        {
          run: {
            id: "r",
            planId: "x",
            planName: "Plan",
            userId: "u1",
            status: "running",
            steps: [],
          },
          stages: [],
          canResume: false,
        },
      ],
      projects: async () => [entry(0), entry(2)],
    }).readDashboard(session);

    expect(outcome).toMatchObject({
      kind: "ready",
      dashboard: {
        profile: {
          accountId: "u1",
          displayName: "Ada",
          avatar: { version, mimeType: "image/png" },
        },
        runs: { status: "ready", items: [{ id: "r" }] },
        projects: {
          status: "ready",
          items: [
            { id: "p", assigned: true, icon: null, progress: null },
            { progress: { percent: 40, completed: 1, total: 2 } },
          ],
        },
      },
    });
  });

  it("leaves the avatar empty when there is none", async () => {
    await expect(dashboard().readDashboard(session)).resolves.toMatchObject({
      dashboard: { profile: { avatar: null } },
    });
  });

  it("leaves the avatar empty when its read fails", async () => {
    const failure = new Error("storage");
    const outcome = await dashboard({
      currentUser: imageUser,
      userService: {
        getAvatarDigest: async () => {
          throw failure;
        },
      },
    }).readDashboard(session);

    expect(outcome).toMatchObject({
      dashboard: { profile: { avatar: null } },
    });
    expect(logCaughtError).toHaveBeenCalledWith(
      "PicaMobileDashboardService",
      failure,
    );
  });
});

describe("PagesPicaMobileDashboard sections", () => {
  it("marks refused and failed sections without stopping the others", async () => {
    const refusals = [
      new ProjectAccessDeniedError(),
      new AgentError("plan_access_denied"),
    ];

    for (const refusal of refusals) {
      const outcome = await dashboard({
        runs: async () => {
          throw refusal;
        },
      }).readDashboard(session);

      expect(outcome).toMatchObject({
        dashboard: {
          runs: { status: "forbidden" },
          projects: { status: "ready" },
        },
      });
    }

    for (const failure of [new AgentError("plan_invalid"), new Error("x")]) {
      const outcome = await dashboard({
        projects: async () => {
          throw failure;
        },
      }).readDashboard(session);

      expect(outcome).toMatchObject({
        dashboard: { runs: { status: "ready" }, projects: { status: "error" } },
      });
    }
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });
});

describe("PagesPicaMobileDashboard.readAvatar", () => {
  it("ends the session when the account no longer holds", async () => {
    await expect(
      dashboard({ currentUser: null }).readAvatar(session, version),
    ).resolves.toEqual({ kind: "sessionEnded" });
  });

  it("does not find a missing avatar or another version", async () => {
    await expect(dashboard().readAvatar(session, version)).resolves.toEqual({
      kind: "notFound",
    });
    await expect(
      dashboard({
        currentUser: imageUser,
        userService: imageService,
      }).readAvatar(session, "old"),
    ).resolves.toEqual({ kind: "notFound" });
  });

  it("delivers the current version as Base64", async () => {
    await expect(
      dashboard({
        currentUser: imageUser,
        userService: imageService,
      }).readAvatar(session, version),
    ).resolves.toEqual({
      kind: "ready",
      avatar: {
        version,
        mimeType: "image/png",
        data: Buffer.from("small").toString("base64"),
      },
    });
  });
});
