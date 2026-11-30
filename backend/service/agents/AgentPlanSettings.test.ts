import { describe, expect, it, vi } from "vitest";

import { writePlanAccess } from "@/backend/database/repositories/agent/AgentPlanAccessRepository";
import { AgentError } from "@/backend/error/AgentErrors";

import { AgentPlanSettings } from "./AgentPlanSettings";

import type { Mock } from "vitest";

/** Stands in for a collaborator of any type in a test. */
function double(value: object): never {
  return value as never;
}

vi.mock(
  "@/backend/database/repositories/agent/AgentPlanAccessRepository",
  () => ({ writePlanAccess: vi.fn(async () => {}) }),
);

interface Fixture {
  readonly settings: AgentPlanSettings;
  readonly dependencies: {
    readonly plans: Record<string, Mock>;
    readonly access: Record<string, Mock>;
    readonly teams: Record<string, Mock>;
    readonly revise: Mock;
  };
}

function fixture(change: object): Fixture {
  const previous = { id: "plan", revision: 4, projectId: "old" };
  const dependencies = {
    plans: { save: vi.fn(async () => {}) },
    access: { require: vi.fn(async () => previous) },
    teams: {
      validateChange: vi.fn(async () => change),
      recordAdminAction: vi.fn(async () => {}),
    },
    revise: vi.fn(async () => ({ projectId: "new" })),
  };
  return {
    dependencies,
    settings: new AgentPlanSettings(double(dependencies)),
  };
}

describe("AgentPlanSettings", () => {
  it("refuses a stale access revision", async () => {
    const { settings, dependencies } = fixture({});

    await expect(
      settings.save("u", "plan", double({ plan: {}, access: { revision: 3 } })),
    ).rejects.toEqual(new AgentError("plan_conflict"));
    expect(dependencies.revise).not.toHaveBeenCalled();
  });

  it("saves the graph alone without an access change", async () => {
    const { settings, dependencies } = fixture({});

    const revision = await settings.save(
      "u",
      "plan",
      double({
        plan: "graph",
        access: { revision: 4 },
      }),
    );

    expect(revision).toBe(5);
    expect(dependencies.teams.validateChange).toHaveBeenCalledWith(
      { id: "plan", revision: 4, projectId: "new" },
      { revision: 4 },
    );
    expect(dependencies.plans.save).toHaveBeenCalledWith(
      { projectId: "new" },
      false,
      undefined,
      "u",
    );
    expect(dependencies.teams.recordAdminAction).toHaveBeenCalledWith(
      "u",
      expect.objectContaining({ id: "plan" }),
      "admin_saved",
    );
  });

  it.each([{ teams: [] }, { ownerId: "o" }])(
    "writes the access change %j with the graph",
    async (change) => {
      const { settings, dependencies } = fixture(change);

      const revision = await settings.save(
        "u",
        "plan",
        double({
          plan: {},
          access: { revision: 4 },
        }),
      );
      const callback = dependencies.plans.save.mock.calls[0]?.[2] as (
        transaction: unknown,
      ) => Promise<void>;
      await callback("tx");

      expect(revision).toBe(6);
      expect(writePlanAccess).toHaveBeenCalledWith("tx", {
        planId: "plan",
        actorId: "u",
        ...change,
        revision: 5,
      });
    },
  );
});
