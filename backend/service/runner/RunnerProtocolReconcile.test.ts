import { describe, expect, it } from "vitest";

import { applyRunnerMessage } from "./RunnerProtocol";

import type { RunnerExecution } from "@/definition/RunnerExecution";
import type {
  RunnerJob,
  RunnerMessage,
  RunnerPlanBinding,
  RunnerState,
} from "@/definition/RunnerProtocol";

type ReconcileMessage = Extract<RunnerMessage, { type: "reconcile" }>;

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION_ID = "99999999-9999-4999-8999-999999999999";
const JOB_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_JOB_ID = "44444444-4444-4444-8444-444444444444";
const ATTEMPT_ID = "55555555-5555-4555-8555-555555555555";
function binding(
  overrides: Partial<RunnerPlanBinding> = {},
): RunnerPlanBinding {
  return {
    planId: "66666666-6666-4666-8666-666666666666",
    runId: "77777777-7777-4777-8777-777777777777",
    stepId: "start",
    attemptId: ATTEMPT_ID,
    planRevision: 1,
    ...overrides,
  };
}

function command(overrides: object = {}): RunnerExecution {
  return {
    program: { kind: "cli" },
    ...overrides,
  } as unknown as RunnerExecution;
}

function job(overrides: Partial<RunnerJob> = {}): RunnerJob {
  return {
    jobId: JOB_ID,
    sessionId: SESSION_ID,
    status: "queued",
    ...overrides,
  };
}

function state(
  jobs: readonly RunnerJob[],
  overrides: Partial<RunnerState> = {},
): RunnerState {
  return {
    version: 1,
    sessionId: SESSION_ID,
    sequence: 3,
    lastEventId: null,
    jobs: [...jobs],
    ...overrides,
  };
}

function reconcile(
  overrides: Partial<ReconcileMessage> = {},
): ReconcileMessage {
  return {
    version: 1,
    type: "reconcile",
    sessionId: SESSION_ID,
    sequence: 3,
    jobs: [],
    ...overrides,
  };
}

function applied(
  current: RunnerState,
  message: RunnerMessage,
): ReturnType<typeof applyRunnerMessage> {
  return applyRunnerMessage(current, message);
}

describe("reconciliation", () => {
  it("marks unreported active jobs lost and answers with the wire state", () => {
    const running = job({ status: "running" });
    const accepted = job({ jobId: "a", status: "accepted" });
    const queued = job({ jobId: "b", status: "queued" });
    const reported = job({ jobId: "c", status: "running" });
    const current = state([running, accepted, queued, reported]);

    const outcome = applied(
      current,
      reconcile({
        jobs: [reported],
        runnerVersion: "9.9.9",
        executionLeaseVersion: 1,
        communicationVersion: 1,
        planControlVersion: 1,
        managedExecutionVersion: 1,
      }),
    );

    expect(outcome.state.jobs.map((entry) => entry.status)).toEqual([
      "lost",
      "lost",
      "queued",
      "running",
    ]);
    expect(outcome.state.runnerVersion).toBe("9.9.9");
    expect(outcome.state.executionLeaseVersion).toBe(1);
    expect(outcome.reply).toMatchObject({
      type: "reconcile",
      outputJournalVersion: 2,
      communicationVersion: 1,
      planControlVersion: 1,
    });
  });

  it("refuses a journal ahead of Pages, duplicates and unknown jobs", () => {
    const stored = job({ plan: binding() });
    const cases: [ReconcileMessage, string][] = [
      [reconcile({ sequence: 4 }), "Runner journal ahead of Pages"],
      [reconcile({ jobs: [stored, stored] }), "Duplicate runner job"],
      [
        reconcile({ jobs: [{ ...stored, sessionId: OTHER_SESSION_ID }] }),
        "Unknown runner job",
      ],
      [
        reconcile({ jobs: [{ ...stored, jobId: OTHER_JOB_ID }] }),
        "Unknown runner job",
      ],
      [
        reconcile({
          jobs: [{ ...stored, plan: binding({ planRevision: 2 }) }],
        }),
        "Unknown runner job",
      ],
    ];

    for (const [message, error] of cases)
      expect(() => applied(state([stored]), message)).toThrow(error);
  });

  it("accepts a reported job with an identical plan and one without a plan", () => {
    const planned = job({ plan: binding() });
    const planless = job({ jobId: OTHER_JOB_ID });

    expect(() =>
      applied(
        state([planned, planless]),
        reconcile({ jobs: [planned, planless] }),
      ),
    ).not.toThrow();
  });
});

describe("reconciliation capability checks", () => {
  it("requires newer capabilities for outstanding account, browser and progress jobs", () => {
    const required =
      "Runner update required for outstanding account, browser or progress jobs";
    for (const execution of [
      { agentAccount: "account" },
      { browser: true },
      { progressVersion: 1 },
    ])
      expect(() =>
        applied(
          state([job({ status: "running", execution: command(execution) })]),
          reconcile(),
        ),
      ).toThrow(required);
  });

  it("accepts those jobs once the capability exists or the job is finished", () => {
    const needy = command({
      agentAccount: "account",
      browser: true,
      progressVersion: 1,
    });
    const capable = reconcile({
      agentAccountsVersion: 1,
      browserVersion: 1,
      progressVersion: 1,
    });

    expect(() =>
      applied(state([job({ status: "queued", execution: needy })]), capable),
    ).not.toThrow();
    expect(() =>
      applied(
        state([job({ status: "completed", execution: needy })]),
        reconcile(),
      ),
    ).not.toThrow();
  });

  it("requires exact results for outstanding CLI result payload jobs", () => {
    const exact = command({ resultPayloadVersion: 1 });
    const message =
      "Runner 1.13.0 is required for outstanding exact-result jobs";

    expect(() =>
      applied(state([job({ execution: exact })]), reconcile()),
    ).toThrow(message);
    expect(() =>
      applied(
        state([job({ execution: exact })]),
        reconcile({ resultPayloadVersion: 1 }),
      ),
    ).not.toThrow();
    expect(() =>
      applied(
        state([
          job({
            execution: command({
              program: { kind: "script" },
              resultPayloadVersion: 1,
            }),
          }),
        ]),
        reconcile(),
      ),
    ).not.toThrow();
    expect(() =>
      applied(
        state([job({ status: "failed", execution: exact })]),
        reconcile(),
      ),
    ).not.toThrow();
  });
});

describe("reconciliation of outstanding jobs", () => {
  it("requires continuation support for outstanding continuation jobs", () => {
    const resumed = job({ execution: command({ continuation: {} }) });
    const message =
      "Runner 1.16.0 is required for outstanding continuation jobs";

    expect(() => applied(state([resumed]), reconcile())).toThrow(message);
    expect(() =>
      applied(state([resumed]), reconcile({ continuationVersion: 1 })),
    ).not.toThrow();
    expect(() =>
      applied(state([{ ...resumed, status: "lost" }]), reconcile()),
    ).not.toThrow();
  });

  it("requires chunk journals for active or unread journal jobs", () => {
    const message = "Runner update required for outstanding chunk journals";
    const journaled = job({ outputJournalVersion: 2 });
    const unread = job({
      outputJournalVersion: 2,
      status: "completed",
      historyCursor: 1,
      historyLength: 3,
    });
    const unreadWithoutCursor = job({
      outputJournalVersion: 2,
      status: "completed",
      historyLength: 3,
    });
    const settled = job({
      outputJournalVersion: 2,
      status: "completed",
      historyCursor: 3,
      historyLength: 3,
    });
    const settledWithoutCounts = job({
      outputJournalVersion: 2,
      status: "completed",
    });
    const legacy = job({ outputJournalVersion: undefined });

    for (const blocked of [journaled, unread, unreadWithoutCursor])
      expect(() => applied(state([blocked]), reconcile())).toThrow(message);
    for (const allowed of [settled, settledWithoutCounts, legacy])
      expect(() => applied(state([allowed]), reconcile())).not.toThrow();
    expect(() =>
      applied(state([journaled]), reconcile({ outputJournalVersion: 2 })),
    ).not.toThrow();
  });

  it("requires managed execution for outstanding managed jobs", () => {
    const managed = job({ plan: binding({ managed: true }) });
    const message = "Runner update required for outstanding managed execution";

    expect(() => applied(state([managed]), reconcile())).toThrow(message);
    expect(() =>
      applied(state([managed]), reconcile({ managedExecutionVersion: 1 })),
    ).not.toThrow();
    expect(() =>
      applied(state([{ ...managed, status: "failed" }]), reconcile()),
    ).not.toThrow();
    expect(() =>
      applied(state([job({ plan: binding() })]), reconcile()),
    ).not.toThrow();
  });
});
