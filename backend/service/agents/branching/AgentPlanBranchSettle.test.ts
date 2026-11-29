import { describe, expect, it, vi } from "vitest";

import { logDiagnostic } from "@/backend/logging/Logger";

import {
  hasPendingEvents,
  isStaleStart,
  pendingEventPrompt,
  queuePlanEvents,
  settleEventPrompt,
  settlePlanBranching,
  startedStep,
  unstartedChanges,
  eventPrompt,
  eventStart,
} from "./AgentPlanBranchSettle";
import {
  activeRun,
  eventEdge,
  flowEdge,
  node,
  step,
} from "./PlanBranchingTestFixture";
import { newPlanBranchingState } from "./AgentPlanBranchState";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

const eventPlan = {
  nodes: [node("a"), node("b")],
  edges: [eventEdge("a", "b")],
};

describe("eventPrompt", () => {
  it("removes the closing report", () => {
    expect(eventPrompt("News\n```pages-report x\n{}\n```\n")).toBe("News");
  });

  it("is empty without output", () => {
    expect(eventPrompt(null)).toBe("");
    expect(eventPrompt("```pages-report\n{}\n```")).toBe("");
  });
});

describe("queuePlanEvents", () => {
  it("does nothing for a plan without branching", () => {
    const active = activeRun({ nodes: [node("a")], edges: [] }, [step("a")]);

    queuePlanEvents(active);

    expect(active.branching).toBeUndefined();
  });

  it("queues the result of a finished sender once", () => {
    const active = activeRun(eventPlan, [
      step("a", { status: "succeeded", output: "news", activation: 2 }),
      step("b", { status: "running" }),
    ]);

    queuePlanEvents(active);
    queuePlanEvents(active);

    expect(active.branching?.pending).toEqual([
      { targetId: "b", sourceId: "a", sourceActivation: 2, prompt: "news" },
    ]);
  });

  it("ignores unfinished senders and edges that return no event", () => {
    const active = activeRun(
      {
        nodes: [node("a"), node("b")],
        edges: [eventEdge("a", "b"), flowEdge("a", "b")],
      },
      [step("a", { status: "running" }), step("b")],
    );

    queuePlanEvents(active);

    expect(active.branching?.pending).toEqual([]);
  });

  it("counts a sender without activation as its first start", () => {
    const active = activeRun(eventPlan, [
      step("a", { status: "succeeded", output: null }),
      step("b"),
    ]);

    queuePlanEvents(active);

    expect(active.branching?.pending[0]).toMatchObject({
      sourceActivation: 1,
      prompt: "",
    });
  });
});

describe("event bookkeeping", () => {
  it("reports and forgets the prompt of a start", () => {
    const active = activeRun(eventPlan, []);

    expect(pendingEventPrompt(active, "b")).toBeNull();
    expect(hasPendingEvents(active)).toBe(false);

    active.branching = newPlanBranchingState();
    active.branching.prompts.set("b", "news");
    active.branching.pending.push({
      targetId: "b",
      sourceId: "a",
      sourceActivation: 1,
      prompt: "x",
    });

    expect(pendingEventPrompt(active, "b")).toBe("news");
    expect(hasPendingEvents(active)).toBe(true);
    settleEventPrompt(active, "b");
    expect(pendingEventPrompt(active, "b")).toBeNull();
  });

  it("forgets a prompt of a run without bookkeeping", () => {
    expect(() =>
      settleEventPrompt(activeRun(eventPlan, []), "b"),
    ).not.toThrow();
  });
});

describe("startedStep", () => {
  it("keeps the shape of a run without branching", () => {
    const active = activeRun({ nodes: [node("a")], edges: [] }, [step("a")]);

    expect(startedStep(active, "a")).toEqual({ status: "running" });
  });

  it("counts the starts of a node", () => {
    const active = activeRun(eventPlan, [step("b", { activation: 2 })]);

    expect(startedStep(active, "b")).toEqual({
      status: "running",
      activation: 3,
      failureStop: undefined,
    });
    expect(startedStep(active, "unknown")).toMatchObject({ activation: 1 });
  });
});

describe("unstartedChanges", () => {
  const running = { status: "failed" } as const;
  const paused = { status: "paused" } as const;

  it("passes other changes through", () => {
    const active = activeRun(eventPlan, [step("b", { activation: 3 })]);

    expect(unstartedChanges(active, "b", running)).toBe(running);
  });

  it("passes a pause of a plan without branching through", () => {
    const active = activeRun({ nodes: [], edges: [] }, []);

    expect(unstartedChanges(active, "b", paused)).toBe(paused);
  });

  it("takes back the count of a start that never took place", () => {
    const active = activeRun(eventPlan, [
      step("b", { activation: 3 }),
      step("c", { activation: 1 }),
    ]);

    expect(unstartedChanges(active, "b", paused)).toEqual({
      status: "paused",
      activation: 2,
    });
    expect(unstartedChanges(active, "c", paused).activation).toBeUndefined();
    expect(unstartedChanges(active, "none", paused).activation).toBeUndefined();
  });
});

describe("isStaleStart", () => {
  it("accepts a start without a count and the current start", () => {
    const active = activeRun(eventPlan, [step("b", { activation: 2 })]);

    expect(isStaleStart(active, "b", undefined)).toBe(false);
    expect(isStaleStart(active, "b", 2)).toBe(false);
    expect(logDiagnostic).not.toHaveBeenCalled();
  });

  it("ignores and reports the late result of an earlier start", () => {
    const active = activeRun(eventPlan, [step("b", { activation: 2 })]);

    expect(isStaleStart(active, "b", 1)).toBe(true);
    expect(logDiagnostic).toHaveBeenCalledOnce();
  });
});

describe("eventStart", () => {
  const trigger = {
    kind: "event",
    sources: [{ stepId: "a", activation: 1 }],
    promptLength: 4,
  } as const;

  it("is empty for a regular start", () => {
    const active = activeRun(eventPlan, [step("b")]);

    expect(eventStart(active, "b")).toEqual({});
  });

  it("fails when the news that started the node is gone", () => {
    const active = activeRun(eventPlan, [step("b", { trigger })]);

    expect(() => eventStart(active, "b")).toThrow(
      expect.objectContaining({ code: "plan_event_prompt_empty" }),
    );
  });

  it("hands over the news of the event", () => {
    const active = activeRun(eventPlan, [
      step("b", { trigger, activation: 4 }),
      step("c", { trigger }),
    ]);
    active.branching = newPlanBranchingState();
    active.branching.prompts.set("b", "news");
    active.branching.prompts.set("c", "more");

    expect(eventStart(active, "b")).toEqual({
      event: { prompt: "news", activation: 4, sourceStepIds: ["a"] },
    });
    expect(eventStart(active, "c").event?.activation).toBe(1);
  });
});

describe("settlePlanBranching without work", () => {
  it("does nothing for a plan without branching", () => {
    const active = activeRun({ nodes: [node("a")], edges: [] }, [step("a")]);

    expect(settlePlanBranching(active)).toBe(false);
  });

  it("changes nothing while the sender is still running", () => {
    const active = activeRun(eventPlan, [
      step("a", { status: "running" }),
      step("b", { status: "succeeded" }),
    ]);

    expect(settlePlanBranching(active)).toBe(false);
  });
});
