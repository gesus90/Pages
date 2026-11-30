import { describe, expect, it, vi } from "vitest";

import { createPlanSessionObserver } from "./AgentPlanSessionObserver";

import type { PlanSessionObserver } from "@/backend/agents/AgentPlanExecution";
import type { AgentPlanActivity } from "@/definition/AgentPlanProgress";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

function recordOf(overrides: object = {}): AgentPlanSessionRecord {
  return {
    attemptId: "attempt-1",
    events: ["Full environment – kept", "stale"],
    requested: { model: "m" },
    effective: { model: "m" },
    ...overrides,
  } as unknown as AgentPlanSessionRecord;
}

/** Requires the optional members that the observer implements. */
function requiredObserver(
  observer: PlanSessionObserver,
): Required<PlanSessionObserver> {
  const { activity, capabilities, progressed, retired } = observer;
  if (!activity || !capabilities || !progressed || !retired)
    throw new Error("Expected the observer to implement every member.");
  return { ...observer, activity, capabilities, progressed, retired };
}

function setup(record: AgentPlanSessionRecord | null): {
  readonly node: { record: AgentPlanSessionRecord | null; hasStarted: boolean };
  readonly complete: ReturnType<typeof vi.fn>;
  readonly observer: Required<PlanSessionObserver>;
} {
  const node = { record, hasStarted: false };
  const complete = vi.fn(async () => {});
  return {
    node,
    complete,
    observer: requiredObserver(createPlanSessionObserver(node, complete)),
  };
}

const busy: AgentPlanActivity = { reportedAt: "now", titles: ["busy"] };

describe("createPlanSessionObserver", () => {
  it("writes activity and capabilities", () => {
    const { observer, complete } = setup(recordOf());
    observer.activity(busy);
    observer.capabilities(double({ resume: true }));
    expect(complete).toHaveBeenNthCalledWith(1, { activity: busy });
    expect(complete).toHaveBeenNthCalledWith(2, {
      continuationCapabilities: { resume: true },
    });
  });

  it("ignores events of an earlier attempt", () => {
    const { observer, complete, node } = setup(recordOf());
    node.record = recordOf({ attemptId: "attempt-2" });
    observer.activity(busy);
    observer.started(double({ mode: "x" }));
    expect(complete).not.toHaveBeenCalled();
    expect(node.hasStarted).toBe(false);
  });

  it("writes every event without a record attempt", () => {
    const { observer, complete } = setup(null);
    observer.activity(busy);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("records a confirmed retirement", () => {
    const { observer, complete } = setup(recordOf({ events: undefined }));
    observer.retired(
      double({
        isConfirmed: true,
        containment: "pid_namespace",
        endedAt: "end",
        exit: { code: 0, signal: null },
        leftovers: 0,
      }),
      "process_exit",
    );
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        closeout: "confirmed",
        containment: "pid_namespace",
        resultCode: 0,
        events: ["resource session retired: process_exit"],
      }),
    );
  });

  it("records a failed retirement without a record", () => {
    const { observer, complete } = setup(null);
    observer.retired(
      {
        isConfirmed: false,
        endedAt: "end",
        exit: null,
        leftovers: 2,
      },
      "process_exit",
    );
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        closeout: "failed",
        containment: undefined,
        resultCode: -1,
        events: ["resource session retired: process_exit"],
      }),
    );
  });
});

describe("createPlanSessionObserver starts and progress", () => {
  it("records a start with all optional details", () => {
    const { observer, complete, node } = setup(recordOf());
    observer.started(
      double({
        mode: "acp",
        runnerJob: "job",
        processId: 5,
        namespace: "ns",
        startedAt: "now",
        unattended: true,
        arguments: ["a", "b"],
      }),
    );
    expect(node.hasStarted).toBe(true);
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        runnerJob: "job",
        namespace: "ns",
        requested: { model: "m", unattended: true },
        effective: { model: "m", arguments: "a b" },
      }),
    );
  });

  it("records a start without optional details", () => {
    const { observer, complete } = setup(recordOf());
    observer.started(double({ mode: "acp", arguments: [] }));
    const changes = complete.mock.calls[0] as unknown as [object];
    expect(changes[0]).not.toHaveProperty("runnerJob");
    expect(changes[0]).not.toHaveProperty("namespace");
  });

  it("marks a start without a record", () => {
    const { observer, complete, node } = setup(null);
    observer.started(double({ mode: "acp", arguments: [] }));
    expect(node.hasStarted).toBe(true);
    expect(complete).not.toHaveBeenCalled();
  });

  it("adds the session id to every shared link", () => {
    const { observer, complete } = setup(
      recordOf({ group: { g: 1 }, loop: { l: 1 }, event: { e: 1 } }),
    );
    observer.identified("s1");
    expect(complete).toHaveBeenCalledWith({
      sessionId: "s1",
      group: { g: 1, acpSessionId: "s1" },
      loop: { l: 1, acpSessionId: "s1" },
      event: { e: 1, acpSessionId: "s1" },
    });
  });

  it("identifies a session without links or record", () => {
    const { observer, complete } = setup(null);
    observer.identified("s1");
    expect(complete).toHaveBeenCalledWith({ sessionId: "s1" });
  });

  it("keeps environment lines and sanitizes progress", () => {
    const { observer, complete } = setup(recordOf());
    observer.progressed(["new sk-abcdefghijklmnop"]);
    expect(complete).toHaveBeenCalledWith({
      events: ["Full environment – kept", "new [redacted]"],
    });
  });

  it("drops a repeated environment line and handles no record", () => {
    const first = setup(recordOf());
    first.observer.progressed(["Full environment – kept"]);
    expect(first.complete).toHaveBeenCalledWith({
      events: ["Full environment – kept"],
    });
    const second = setup(null);
    second.observer.progressed(["a"]);
    expect(second.complete).toHaveBeenCalledWith({ events: ["a"] });
  });
});
