import { describe, expect, it, vi } from "vitest";

import {
  coversTeamEvent,
  PicaMobileNotificationAccess,
} from "./PicaMobileNotificationAccess";

import type { NotificationPreferenceRecord } from "@/backend/database/repositories/mobile/PicaMobileNotificationPreferenceRepository";
import type { PicaMobileNotificationPreferenceRepository } from "@/backend/database/repositories/mobile/PicaMobileNotificationPreferenceRepository";
import type { AgentPlanOwnerRunAccess } from "@/backend/service/agents/AgentPlanOwnerRunReader";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function preference(
  overrides: Partial<NotificationPreferenceRecord>,
): NotificationPreferenceRecord {
  return stub<NotificationPreferenceRecord>({
    accountId: "a",
    teamRuns: true,
    teamRunsSince: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });
}

function granted(relation: string): AgentPlanOwnerRunAccess {
  return stub<AgentPlanOwnerRunAccess>({ status: "granted", relation });
}

function setup(
  access: AgentPlanOwnerRunAccess,
  stored: NotificationPreferenceRecord,
): { decision: PicaMobileNotificationAccess; find: ReturnType<typeof vi.fn> } {
  const find = vi.fn(async () => stored);

  return {
    decision: new PicaMobileNotificationAccess(
      { read: async () => access },
      stub<PicaMobileNotificationPreferenceRepository>({ find }),
    ),
    find,
  };
}

const AFTER = "2026-02-01T00:00:00.000Z";

describe("coversTeamEvent", () => {
  it("covers an event once team runs were on", () => {
    expect(coversTeamEvent(preference({}), AFTER)).toBe(true);
    expect(coversTeamEvent(preference({}), "2026-01-01T00:00:00.000Z")).toBe(
      true,
    );
  });

  it("does not cover an event from before the switch or while it is off", () => {
    expect(coversTeamEvent(preference({}), "2025-12-31T00:00:00.000Z")).toBe(
      false,
    );
    expect(coversTeamEvent(preference({ teamRuns: false }), AFTER)).toBe(false);
    expect(coversTeamEvent(preference({ teamRunsSince: null }), AFTER)).toBe(
      false,
    );
  });
});

describe("PicaMobileNotificationAccess", () => {
  it("passes a denied or gone run through without reading choices", async () => {
    for (const access of [{ status: "denied" }, { status: "gone" }]) {
      const { decision, find } = setup(
        stub<AgentPlanOwnerRunAccess>(access),
        preference({}),
      );

      await expect(decision.read("a", "r", AFTER)).resolves.toBe(access);
      expect(find).not.toHaveBeenCalled();
    }
  });

  it("tells the starter without reading choices", async () => {
    const access = granted("starter");
    const { decision, find } = setup(access, preference({}));

    await expect(decision.read("a", "r", AFTER)).resolves.toBe(access);
    expect(find).not.toHaveBeenCalled();
  });

  it("tells a team member while the team choice covers the event", async () => {
    const access = granted("team");
    const { decision } = setup(access, preference({}));

    await expect(decision.read("a", "r", AFTER)).resolves.toBe(access);
  });

  it("denies a team member whose choice is off", async () => {
    const { decision } = setup(
      granted("team"),
      preference({ teamRuns: false }),
    );

    await expect(decision.read("a", "r", AFTER)).resolves.toEqual({
      status: "denied",
    });
  });
});
