import { describe, expect, it } from "vitest";

import { planRecoveryTerms } from "./AgentPlanRecoveryPrompt";
import { savedPlan } from "./AgentPlanRecoveryTestFixture";

import type {
  AgentPlanRecoveryDirective,
  AgentPlanSnapshot,
} from "../AgentPlanSnapshot";

function snapshotOf(
  directive: Partial<AgentPlanRecoveryDirective> | null,
): AgentPlanSnapshot {
  const plan = savedPlan();
  if (!directive) return { plan, steps: [] };
  return {
    plan,
    steps: [],
    recovery: {
      sourceRunId: "source-run",
      mode: "native_resume",
      retriedStepIds: ["step"],
      loopIterations: {},
      resumeSessions: {},
      ...directive,
    },
  };
}

const PLAIN = { sessionGroup: undefined, loop: null } as const;

describe("planRecoveryTerms without a loop", () => {
  it("gives a run without directive no note and no session", () => {
    expect(planRecoveryTerms(snapshotOf(null), "step", PLAIN)).toEqual({
      note: "",
      resumeSessionId: null,
    });
  });

  it("resumes the native session of a retried step", () => {
    const terms = planRecoveryTerms(
      snapshotOf({ resumeSessions: { step: "native" } }),
      "step",
      PLAIN,
    );

    expect(terms.resumeSessionId).toBe("native");
    expect(terms.note).toContain("source-run");
    expect(terms.note).toContain(
      "attempts to continue the earlier agent session",
    );
  });

  it("prefers the session of the group and falls back to the step", () => {
    const sessions = { step: "own", group: "shared" };

    expect(
      planRecoveryTerms(snapshotOf({ resumeSessions: sessions }), "step", {
        sessionGroup: "group",
        loop: null,
      }).resumeSessionId,
    ).toBe("shared");
    expect(
      planRecoveryTerms(snapshotOf({ resumeSessions: sessions }), "step", {
        sessionGroup: "unknown",
        loop: null,
      }).resumeSessionId,
    ).toBe("own");
  });

  it("opens a new session when no native session is known", () => {
    const terms = planRecoveryTerms(snapshotOf({}), "step", PLAIN);

    expect(terms.resumeSessionId).toBeNull();
    expect(terms.note).toContain("which does not remember the earlier attempt");
  });

  it("never resumes in new-session mode", () => {
    const terms = planRecoveryTerms(
      snapshotOf({ mode: "new_session", resumeSessions: { step: "native" } }),
      "step",
      PLAIN,
    );

    expect(terms.resumeSessionId).toBeNull();
    expect(terms.note).toContain("new agent session");
  });

  it("appends the saved context of the step", () => {
    const terms = planRecoveryTerms(
      snapshotOf({ contextByStepId: { step: "SAVED CONTEXT" } }),
      "step",
      PLAIN,
    );

    expect(terms.note.endsWith("SAVED CONTEXT")).toBe(true);
  });

  it("tells a fresh workflow run apart from a resume", () => {
    const terms = planRecoveryTerms(
      snapshotOf({ isRestart: true }),
      "step",
      PLAIN,
    );

    expect(terms.note).toContain("## Explicit fresh workflow run");
    expect(terms.note).toContain("Source run: source-run.");
  });

  it("gives work that never started no note but the group session", () => {
    const terms = planRecoveryTerms(
      snapshotOf({
        retriedStepIds: [],
        resumeSessions: { group: "shared" },
      }),
      "step",
      { sessionGroup: "group", loop: null },
    );

    expect(terms).toEqual({ note: "", resumeSessionId: "shared" });
  });
});

describe("planRecoveryTerms inside a loop", () => {
  const loop = { loopId: "loop", policy: "reuse", iteration: 2 } as const;
  const directive = {
    loopIterations: { loop: 2 },
    resumeSessions: { step: "native" },
  };

  it("continues the iteration the earlier run left unfinished", () => {
    const terms = planRecoveryTerms(snapshotOf(directive), "step", {
      sessionGroup: undefined,
      loop,
    });

    expect(terms.resumeSessionId).toBe("native");
    expect(terms.note).toContain("source-run");
  });

  it("treats every other iteration like new work", () => {
    const terms = planRecoveryTerms(snapshotOf(directive), "step", {
      sessionGroup: undefined,
      loop: { ...loop, iteration: 3 },
    });

    expect(terms).toEqual({ note: "", resumeSessionId: null });
  });
});
