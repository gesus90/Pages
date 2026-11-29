import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { ScheduledAcpSession } from "./ScheduledAcpSession";
import { wrapAcpSession } from "./AcpScheduledSessionWrap";

import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type { AcpResourceRecord } from "@/definition/AcpResource";

function setup(): {
  readonly context: Parameters<typeof wrapAcpSession>[3];
  readonly session: ScheduledAcpSession;
} {
  const record = {
    instanceId: "i",
    runId: "run-1",
  } as unknown as AcpResourceRecord;
  const context = {
    active: new Map([["i", record]]),
    transition: vi.fn().mockResolvedValue(undefined),
    finish: vi.fn().mockResolvedValue(true),
    cleanupLease: vi.fn().mockResolvedValue({ remaining: 0 }),
  };
  const closeNative = vi
    .fn()
    .mockRejectedValue(new AgentError("plan_local_control_failed"));
  const native = {
    turn: new Promise(() => undefined),
    close: closeNative,
  } as unknown as PlanSession;
  return {
    context,
    session: wrapAcpSession("i", native, undefined, context),
  };
}

describe("wrapAcpSession", () => {
  it("wraps the session into a scheduled session", () => {
    expect(setup().session).toBeInstanceOf(ScheduledAcpSession);
  });

  it("routes lifecycle callbacks to the scheduler with the instance id", async () => {
    const { context, session } = setup();
    await expect(session.close()).rejects.toBeInstanceOf(AgentError);
    expect(context.transition).toHaveBeenCalledWith("i", "closing", undefined);
    expect(context.cleanupLease).toHaveBeenCalledTimes(1);
    expect(context.finish).toHaveBeenCalledWith("i", true);
  });
});
