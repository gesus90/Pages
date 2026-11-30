import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { AgentPlanActiveRunError } from "@/backend/error/AgentPlanActiveRunError";
import { canRunPlan } from "@/definition/AgentPlanTeam";

import { AgentPlanStartActions } from "./AgentPlanStartActions";
import { executePlanStart } from "./AgentPlanStartRejections";

vi.mock("@/definition/AgentPlanTeam", () => ({ canRunPlan: vi.fn() }));
vi.mock("@/definition/AgentPlanGraph", () => ({
  withoutTicketFlow: (plan: unknown) => ({ stripped: plan }),
}));
vi.mock("./AgentPlanStartRejections", () => ({ executePlanStart: vi.fn() }));

const plan = { id: "plan", revision: 4 };

function fixture(extra: Record<string, unknown> = {}): {
  readonly actions: AgentPlanStartActions;
  readonly d: Record<string, Record<string, ReturnType<typeof vi.fn>>> &
    Record<string, ReturnType<typeof vi.fn>>;
} {
  const d = {
    access: { require: vi.fn().mockResolvedValue(plan) },
    runs: {
      activeForPlan: vi.fn().mockResolvedValue(null),
      find: vi.fn(),
      acknowledge: vi.fn().mockResolvedValue("acknowledged"),
    },
    preparation: { prepare: vi.fn().mockResolvedValue("snapshot") },
    engine: { start: vi.fn().mockResolvedValue("run") },
    plans: { save: vi.fn() },
    revise: vi.fn().mockResolvedValue(plan),
    ...extra,
  };
  return { actions: new AgentPlanStartActions(d), d: d as never };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(canRunPlan).mockReturnValue(true);
  vi.mocked(executePlanStart).mockImplementation(
    async (dependencies, identity, prepare, start) => start(await prepare()),
  );
});

describe("owners", () => {
  it("reads the owners of the prepared snapshot", async () => {
    const startResources = { owners: vi.fn().mockResolvedValue(["owner"]) };
    const { actions } = fixture({ startResources });
    await expect(actions.owners("user", "plan")).resolves.toEqual(["owner"]);
    expect(startResources.owners).toHaveBeenCalledWith("snapshot");
  });

  it("has no owners without start resources", async () => {
    await expect(fixture().actions.owners("user", "plan")).resolves.toEqual([]);
  });

  it("refuses a plan the person cannot run", async () => {
    vi.mocked(canRunPlan).mockReturnValue(false);
    await expect(fixture().actions.owners("user", "plan")).rejects.toThrow(
      expect.objectContaining({ code: "plan_access_denied" }),
    );
  });

  it("returns no owners when validation refuses the dispatch", async () => {
    for (const error of [
      new AgentError("plan_invalid"),
      new AgentExecutionError("accessDenied"),
    ]) {
      const { actions } = fixture({
        preparation: { prepare: vi.fn().mockRejectedValue(error) },
      });
      await expect(actions.owners("user", "plan")).resolves.toEqual([]);
    }
  });

  it("rethrows other preparation failures", async () => {
    const failure = new Error("down");
    const { actions } = fixture({
      preparation: { prepare: vi.fn().mockRejectedValue(failure) },
    });
    await expect(actions.owners("user", "plan")).rejects.toBe(failure);
  });
});

describe("play", () => {
  it("starts the saved revision", async () => {
    const { actions, d } = fixture();
    const journal = { recordStartRejection: vi.fn() };
    await expect(
      actions.play("user", "plan", 1, journal as never),
    ).resolves.toBe("run");
    expect(vi.mocked(executePlanStart).mock.calls[0]?.[1]).toEqual({
      userId: "user",
      planId: "plan",
      planRevision: 4,
      action: "play",
      journal: journal.recordStartRejection,
    });
    expect(d.engine.start).toHaveBeenCalledWith(
      "user",
      "snapshot",
      undefined,
      journal,
    );
    expect(d.access.require).toHaveBeenCalledTimes(2);
  });

  it("starts without a journal", async () => {
    await fixture().actions.play("user", "plan", undefined);
    expect(vi.mocked(executePlanStart).mock.calls[0]?.[1]).toMatchObject({
      journal: undefined,
    });
  });

  it("refuses a plan the person cannot run", async () => {
    vi.mocked(canRunPlan).mockReturnValue(false);
    await expect(fixture().actions.play("user", "plan", 4)).rejects.toThrow(
      expect.objectContaining({ code: "plan_access_denied" }),
    );
  });

  it("acknowledges an active run of the person", async () => {
    const { actions, d } = fixture();
    d.runs.activeForPlan.mockResolvedValue({ userId: "user" });
    await expect(actions.play("user", "plan", 4)).resolves.toBe("acknowledged");
    expect(executePlanStart).not.toHaveBeenCalled();
  });

  it("hides the active run of someone else", async () => {
    const { actions, d } = fixture();
    d.runs.activeForPlan.mockResolvedValue({ userId: "other" });
    await expect(actions.play("user", "plan", 4)).rejects.toThrow(
      expect.objectContaining({ code: "plan_run_unavailable" }),
    );
  });

  it("acknowledges the run a concurrent start created", async () => {
    const { actions, d } = fixture();
    d.engine.start.mockRejectedValue(new AgentPlanActiveRunError("run-9"));
    d.runs.find.mockResolvedValue({ userId: "user" });
    await expect(actions.play("user", "plan", 4)).resolves.toBe("acknowledged");
  });

  it("rethrows a refusal whose run vanished or another failure", async () => {
    const { actions, d } = fixture();
    const refusal = new AgentPlanActiveRunError("run-9");
    d.engine.start.mockRejectedValue(refusal);
    d.runs.find.mockResolvedValue(null);
    await expect(actions.play("user", "plan", 4)).rejects.toBe(refusal);
    const failure = new Error("down");
    d.engine.start.mockRejectedValue(failure);
    await expect(actions.play("user", "plan", 4)).rejects.toBe(failure);
  });
});

describe("saveAndPlay", () => {
  it("revises and starts the draft atomically", async () => {
    const { actions, d } = fixture();
    await expect(actions.saveAndPlay("user", "plan", { a: 1 })).resolves.toBe(
      "run",
    );
    expect(d.revise).toHaveBeenCalledWith("user", "plan", { a: 1 });
    expect(vi.mocked(executePlanStart).mock.calls[0]?.[1]).toEqual({
      userId: "user",
      planId: "plan",
      planRevision: 5,
      action: "save_and_play",
    });
    expect(d.preparation.prepare).toHaveBeenCalledWith("user", {
      stripped: { ...plan, revision: 5 },
    });
    const save = d.engine.start.mock.calls[0]?.[2] as (c: unknown) => unknown;
    save("create");
    expect(d.plans.save).toHaveBeenCalledWith(plan, false, "create", "user");
  });

  it("refuses a plan the person cannot run", async () => {
    vi.mocked(canRunPlan).mockReturnValue(false);
    const { actions, d } = fixture();
    await expect(actions.saveAndPlay("user", "plan", {})).rejects.toThrow(
      expect.objectContaining({ code: "plan_access_denied" }),
    );
    expect(d.revise).not.toHaveBeenCalled();
  });
});
