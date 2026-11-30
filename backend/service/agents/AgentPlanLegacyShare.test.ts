import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { shareLegacyPlans } from "./AgentPlanLegacyShare";

import type { LegacyShareResult } from "@/backend/database/repositories/agent/AgentPlanRepository";
import type { AccountAccess } from "@/definition/Authorization";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));

function account(
  userId: string,
  overrides: Partial<AccountAccess> = {},
): AccountAccess {
  return {
    userId,
    role: null,
    isAdmin: false,
    mode: "role",
    firstName: "First",
    lastName: "Last",
    isActive: true,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
    ...overrides,
  };
}

type Dependencies = Parameters<typeof shareLegacyPlans>[0];

interface Fixture {
  readonly plans: {
    readonly listLegacyShareCandidates: Mock<
      Dependencies["plans"]["listLegacyShareCandidates"]
    >;
    readonly shareLegacyPlan: Mock<Dependencies["plans"]["shareLegacyPlan"]>;
    readonly releaseLegacyShare: Mock<
      Dependencies["plans"]["releaseLegacyShare"]
    >;
  };
  readonly authorization: {
    readonly snapshot: Mock<Dependencies["authorization"]["snapshot"]>;
  };
}

function fixture(
  candidates: readonly { id: string; ownerId: string }[],
  accounts: readonly AccountAccess[],
  results: Readonly<Record<string, LegacyShareResult>> = {},
): Fixture {
  const plans = {
    listLegacyShareCandidates: vi.fn(async () => candidates),
    shareLegacyPlan: vi.fn(
      async (id: string): Promise<LegacyShareResult> => results[id] ?? "shared",
    ),
    releaseLegacyShare: vi.fn(async () => {}),
  };
  const authorization = {
    snapshot: vi.fn(async () => ({
      roles: [],
      departments: [],
      accounts,
    })),
  };
  return { plans, authorization };
}

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

describe("shareLegacyPlans", () => {
  it("does nothing without marked plans", async () => {
    const dependencies = fixture([], []);
    expect(await shareLegacyPlans(dependencies)).toEqual({
      candidates: 0,
      shared: 0,
      deferred: 0,
      multiple: 0,
      collided: 0,
    });
    expect(dependencies.authorization.snapshot).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("decides every marked plan by the departments of its owner", async () => {
    const dependencies = fixture(
      [
        { id: "shared", ownerId: "member" },
        { id: "led", ownerId: "leader" },
        { id: "collided", ownerId: "member" },
        { id: "none", ownerId: "loner" },
        { id: "inactive", ownerId: "inactive" },
        { id: "unknown", ownerId: "ghost" },
        { id: "several", ownerId: "wanderer" },
      ],
      [
        account("member", { departments: ["sales"] }),
        account("leader", {
          departments: ["ops"],
          managedDepartments: ["ops"],
        }),
        account("loner"),
        account("inactive", { isActive: false, departments: ["sales"] }),
        account("wanderer", {
          departments: ["sales"],
          managedDepartments: ["ops"],
        }),
      ],
      { collided: "collision" },
    );
    expect(await shareLegacyPlans(dependencies)).toEqual({
      candidates: 7,
      shared: 2,
      deferred: 3,
      multiple: 1,
      collided: 1,
    });
    expect(dependencies.plans.shareLegacyPlan).toHaveBeenCalledWith(
      "led",
      "ops",
    );
    expect(dependencies.plans.releaseLegacyShare).toHaveBeenCalledWith(
      "several",
    );
    expect(logEvent).toHaveBeenCalledTimes(4);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { kind: "deferred", count: 3 },
      }),
    );
  });

  it("logs only the outcomes that occurred", async () => {
    const dependencies = fixture(
      [{ id: "plan", ownerId: "member" }],
      [account("member", { departments: ["sales"] })],
    );
    await shareLegacyPlans(dependencies);
    expect(logEvent).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { kind: "shared", count: 1 } }),
    );
  });

  it("logs a failure and keeps the plans marked", async () => {
    const dependencies = fixture([], []);
    const failure = new Error("database down");
    dependencies.plans.listLegacyShareCandidates.mockRejectedValue(failure);
    expect(await shareLegacyPlans(dependencies)).toEqual({
      candidates: 0,
      shared: 0,
      deferred: 0,
      multiple: 0,
      collided: 0,
    });
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanLegacyShare",
      failure,
    );
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "warn",
        event: "agent_plans.legacy_share.failed",
      }),
    );
  });
});
