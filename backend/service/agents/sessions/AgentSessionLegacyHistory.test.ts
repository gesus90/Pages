import { describe, expect, it } from "vitest";

import { legacySessionHistory } from "./AgentSessionLegacyHistory";

import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { AgentSessionAttempt } from "./AgentSessionAttempts";

function attemptWith(
  events: readonly string[],
  times: { turnEndedAt: string | null; startedAt: string | null },
): AgentSessionAttempt {
  const record: AgentPlanSessionRecord = {
    runner: "claude_code",
    mode: "interactive",
    instanceId: "instance",
    sessionId: null,
    processId: null,
    startedAt: times.startedAt,
    turnEndedAt: times.turnEndedAt,
    endedAt: null,
    exit: null,
    closeout: "pending",
    leftoverProcesses: null,
    resultCode: null,
    requested: {
      runner: "claude_code",
      connectionId: "connection",
      connectionName: "",
      model: "model",
      reasoningEffort: null,
      options: null,
      unattended: "",
      mcp: true,
      directory: null,
    },
    effective: null,
    definition: null,
    contract: null,
    acceptance: null,
    events,
  };
  const step: AgentSessionAttempt["step"] = {
    id: "step",
  } as unknown as AgentSessionAttempt["step"];
  return {
    key: { planId: "plan", runId: "run", stepId: "step", attemptId: "a1" },
    step,
    record,
    isLegacy: true,
  };
}

const NO_TIMES = { turnEndedAt: null, startedAt: null };

describe("legacySessionHistory", () => {
  it("numbers the stored lines as status events", () => {
    const page = legacySessionHistory(
      attemptWith(["one", "two"], {
        turnEndedAt: "end",
        startedAt: "start",
      }),
      { after: 0, limit: 10 },
    );

    expect(page.events.map((event) => event.id)).toEqual(["a1:1", "a1:2"]);
    expect(page.events[0]).toMatchObject({
      sequence: 1,
      stepId: "step",
      turn: null,
      kind: "status",
      createdAt: "end",
      text: "one",
      isTruncated: false,
    });
    expect(page).toMatchObject({
      cursor: 2,
      hasMore: false,
      hasEarlier: false,
      retainedFrom: null,
      source: "legacy_record",
    });
  });

  it("falls back to the start time and then to an empty time", () => {
    const started = legacySessionHistory(
      attemptWith(["x"], { turnEndedAt: null, startedAt: "start" }),
      { after: 0, limit: 5 },
    );
    const unknown = legacySessionHistory(attemptWith(["x"], NO_TIMES), {
      after: 0,
      limit: 5,
    });

    expect(started.events[0]?.createdAt).toBe("start");
    expect(unknown.events[0]?.createdAt).toBe("");
  });

  it("reads the head of a long history and reports more", () => {
    const page = legacySessionHistory(attemptWith(["a", "b", "c"], NO_TIMES), {
      after: 0,
      limit: 2,
    });

    expect(page.events.map((event) => event.text)).toEqual(["a", "b"]);
    expect(page.hasMore).toBe(true);
    expect(page.hasEarlier).toBe(false);
  });

  it("reads the tail of a long history and reports earlier events", () => {
    const page = legacySessionHistory(attemptWith(["a", "b", "c"], NO_TIMES), {
      after: 0,
      limit: 2,
      tail: true,
    });

    expect(page.events.map((event) => event.text)).toEqual(["b", "c"]);
    expect(page.hasMore).toBe(false);
    expect(page.hasEarlier).toBe(true);
  });

  it("applies the after and before bounds", () => {
    const page = legacySessionHistory(
      attemptWith(["a", "b", "c", "d"], NO_TIMES),
      { after: 1, before: 4, limit: 10 },
    );

    expect(page.events.map((event) => event.sequence)).toEqual([2, 3]);
  });

  it("keeps the cursor of an empty page", () => {
    const attempt = attemptWith(["a"], NO_TIMES);

    expect(legacySessionHistory(attempt, { after: 1, limit: 10 }).cursor).toBe(
      1,
    );
    expect(
      legacySessionHistory(attemptWith([], NO_TIMES), { after: 0, limit: 10 })
        .cursor,
    ).toBeNull();
  });
});
