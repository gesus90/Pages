import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { readPlanCheckpoint } from "./AgentPlanCheckpointRead";
import { readPlanControlEntry } from "./AgentPlanControlViews";
import { readPlanDiagnostic } from "./AgentPlanDiagnosticRead";
import {
  readPlanControlHistoryRequest,
  readPlanResources,
} from "./AgentPlanResourceReads";
import { readPlanSessionEvents } from "./AgentPlanSessionEventRead";
import { readRunForReading } from "./diagnosis/RunReading";

import type { AgentPlanReadResult } from "@/definition/AgentPlanOperations";
import type { AgentPlanRecoveryEntry } from "@/definition/AgentPlanRecoveryEntry";

/** Passes a partial test double where the production type is required. */
function stubOf(input: unknown): never {
  return input as never;
}

vi.mock("./AgentPlanCheckpointRead", () => ({ readPlanCheckpoint: vi.fn() }));
vi.mock("./AgentPlanControlViews", () => ({ readPlanControlEntry: vi.fn() }));
vi.mock("./AgentPlanDiagnosticRead", () => ({ readPlanDiagnostic: vi.fn() }));
vi.mock("./AgentPlanSessionEventRead", () => ({
  readPlanSessionEvents: vi.fn(),
}));
vi.mock("./diagnosis/RunReading", () => ({ readRunForReading: vi.fn() }));

/** Narrows a read result to the recovery entry it carries. */
function recoveryOf(
  result: AgentPlanReadResult | null,
): AgentPlanRecoveryEntry {
  if (!result || !("recovery" in result))
    throw new Error("Expected a recovery read result.");
  return result.recovery;
}

interface Fixture {
  readonly services: never;
  readonly plans: Record<string, unknown>;
  readonly recovery: Record<string, ReturnType<typeof vi.fn>>;
}

function fixtureOf(overrides: Record<string, unknown> = {}): Fixture {
  const plans = {
    teamRuns: { planOf: vi.fn().mockResolvedValue("plan-1") },
    diagnosis: {
      listRuns: vi.fn().mockResolvedValue({ runs: [] }),
      summarizeFailures: vi.fn().mockResolvedValue({ failures: [] }),
      timeline: vi.fn().mockResolvedValue({ timeline: [] }),
      logs: vi.fn().mockResolvedValue({ logs: [] }),
    },
    readableRun: vi.fn().mockResolvedValue({
      run: { planId: "plan-1" },
      startedBy: "me",
      hiddenFields: [],
    }),
    startRejections: vi.fn().mockResolvedValue(["rej"]),
  };
  const recovery = {
    view: vi.fn().mockResolvedValue(recoveryView()),
  };
  const templates = {
    list: vi.fn().mockResolvedValue([{ id: "tpl" }]),
  };
  return {
    plans,
    recovery,
    services: stubOf({
      plans,
      templates,
      sessions: { history: vi.fn() },
      recovery,
      ...overrides,
    }),
  };
}

function recoveryView(overrides: object = {}): object {
  return {
    planId: "plan-1",
    runId: "run-1",
    revision: 1,
    planRevision: 1,
    currentPlanRevision: 1,
    state: "s",
    continuedBy: null,
    isCleanupUnconfirmed: false,
    cleanupResources: [
      { stepId: "a", x: 1 },
      { stepId: "b", x: 2 },
    ],
    stepNames: { a: "Step A" },
    restart: {},
    resume: {
      available: true,
      reason: null,
      modes: [],
      reusedStepIds: [],
      reviewStepIds: [],
    },
    release: {},
    blockers: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("readPlanResources run evidence", () => {
  it("reads session events with the plan of the run", async () => {
    vi.mocked(readPlanSessionEvents).mockResolvedValue(stubOf({ events: [] }));
    const { services, plans } = fixtureOf();
    expect(
      await readPlanResources(services, "u", "plans.run.session.events.read", {
        runId: "run-1",
      }),
    ).toEqual({ events: [] });
    expect(readPlanSessionEvents).toHaveBeenCalledWith(
      expect.anything(),
      "u",
      { runId: "run-1", planId: "plan-1" },
      plans,
    );
  });

  it("keeps an input that names its plan or has no run", async () => {
    vi.mocked(readPlanDiagnostic).mockResolvedValue(stubOf({ d: 1 }));
    const { services } = fixtureOf();
    const input = { planId: "p", runId: "r" };
    await readPlanResources(services, "u", "plans.run.diagnostics.read", input);
    await readPlanResources(services, "u", "plans.run.diagnostics.read", {
      runId: 1,
    });
    expect(readPlanDiagnostic).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      "u",
      input,
    );
  });

  it("reads checkpoints", async () => {
    vi.mocked(readPlanCheckpoint).mockResolvedValue(stubOf({ c: 1 }));
    const { services } = fixtureOf();
    expect(
      await readPlanResources(services, "u", "plans.run.checkpoint.read", {
        runId: "r",
      }),
    ).toEqual({ c: 1 });
  });

  it("refuses evidence reads without their service", async () => {
    const { services } = fixtureOf({
      sessions: undefined,
      recovery: undefined,
    });
    await expect(
      readPlanResources(services, "u", "plans.run.session.events.read", {}),
    ).rejects.toThrow();
    await expect(
      readPlanResources(services, "u", "plans.run.checkpoint.read", {}),
    ).rejects.toThrow();
  });
});

describe("readPlanResources run diagnosis", () => {
  it("dispatches each diagnosis operation", async () => {
    const { services } = fixtureOf();
    expect(
      await readPlanResources(services, "u", "plans.runs.search", {}),
    ).toEqual({ runs: [] });
    expect(
      await readPlanResources(services, "u", "plans.runs.failures", {}),
    ).toEqual({ failures: [] });
    expect(
      await readPlanResources(services, "u", "plans.run.timeline.read", {}),
    ).toEqual({ timeline: [] });
    expect(
      await readPlanResources(services, "u", "plans.run.logs.read", {}),
    ).toEqual({ logs: [] });
  });

  it("refuses diagnosis without its service", async () => {
    const { services } = fixtureOf({ plans: { diagnosis: undefined } });
    await expect(
      readPlanResources(services, "u", "plans.runs.search", {}),
    ).rejects.toThrow();
  });
});

describe("readPlanResources catalog reads", () => {
  it("ignores unknown operations", async () => {
    const { services } = fixtureOf();
    expect(await readPlanResources(services, "u", "other", {})).toBeNull();
  });

  it("lists the capabilities", async () => {
    const { services } = fixtureOf();
    const result = await readPlanResources(
      services,
      "u",
      "plans.capabilities.read",
      {},
    );
    expect(result).toMatchObject({
      capabilities: { cloneSharing: "create_default" },
    });
    await expect(
      readPlanResources(services, "u", "plans.capabilities.read", { x: 1 }),
    ).rejects.toThrow();
  });

  it("lists and reads templates", async () => {
    const { services } = fixtureOf();
    expect(
      await readPlanResources(services, "u", "plans.templates.list", {
        workspaceId: "w",
      }),
    ).toEqual({ templates: [{ id: "tpl" }] });
    expect(
      await readPlanResources(services, "u", "plans.templates.read", {
        workspaceId: "w",
        templateId: "tpl",
      }),
    ).toEqual({ template: { id: "tpl" } });
    await expect(
      readPlanResources(services, "u", "plans.templates.read", {
        workspaceId: "w",
        templateId: "missing",
      }),
    ).rejects.toThrow();
  });

  it("reads the control state with or without rejection history", async () => {
    vi.mocked(readPlanControlEntry).mockResolvedValue(stubOf({ c: 1 }));
    const { services, plans } = fixtureOf();
    expect(
      await readPlanResources(services, "u", "plans.control.read", {
        planId: "p",
      }),
    ).toEqual({ control: { c: 1 } });
    expect(
      await readPlanResources(services, "u", "plans.control.read", {
        planId: "p",
        includeStartRejections: true,
        beforeRejectionId: "b",
      }),
    ).toEqual({ control: { c: 1, startRejectionHistory: ["rej"] } });
    expect(plans.startRejections).toHaveBeenCalledWith("u", "p", "b");
  });
});

describe("readPlanResources recovery", () => {
  const input = { planId: "plan-1", runId: "run-1" };

  it("builds the recovery entry without a continuation", async () => {
    const { services } = fixtureOf();
    const result = recoveryOf(
      await readPlanResources(services, "u", "plans.run.recovery.read", input),
    );
    expect(result).toMatchObject({
      continuationStatus: "none",
      continuedBy: null,
      latestCleanupFailure: null,
      commandSurface: "editor_and_mcp",
    });
    expect(result.cleanupResources).toEqual([
      { stepId: "a", x: 1, stepName: "Step A" },
      { stepId: "b", x: 2, stepName: "b" },
    ]);
  });

  it("derives the plan from the run", async () => {
    const { services } = fixtureOf();
    await expect(
      readPlanResources(services, "u", "plans.run.recovery.read", {
        runId: "run-1",
      }),
    ).resolves.toBeTruthy();
  });

  it("offers a readable continuation", async () => {
    const { services, recovery } = fixtureOf();
    recovery.view?.mockResolvedValue(
      recoveryView({ continuedBy: "run-2", latestCleanupFailure: { f: 1 } }),
    );
    vi.mocked(readRunForReading).mockResolvedValue(
      stubOf({
        run: { planId: "plan-1" },
      }),
    );
    const result = recoveryOf(
      await readPlanResources(services, "u", "plans.run.recovery.read", input),
    );
    expect(result).toMatchObject({
      continuedBy: "run-2",
      continuationStatus: "available",
      latestCleanupFailure: { f: 1 },
    });
  });

  it("hides continuations of another plan or an unreadable one", async () => {
    const { services, recovery } = fixtureOf();
    recovery.view?.mockResolvedValue(recoveryView({ continuedBy: "run-2" }));
    vi.mocked(readRunForReading).mockResolvedValueOnce(
      stubOf({
        run: { planId: "other" },
      }),
    );
    const first = recoveryOf(
      await readPlanResources(services, "u", "plans.run.recovery.read", input),
    );
    expect(first.continuationStatus).toBe("unavailable");
    vi.mocked(readRunForReading).mockRejectedValueOnce(
      new AgentError("plan_access_denied"),
    );
    const second = recoveryOf(
      await readPlanResources(services, "u", "plans.run.recovery.read", input),
    );
    expect(second.continuedBy).toBeNull();
    vi.mocked(readRunForReading).mockRejectedValueOnce(new Error("boom"));
    await expect(
      readPlanResources(services, "u", "plans.run.recovery.read", input),
    ).rejects.toThrow("boom");
  });

  it("refuses another plan and a missing recovery service", async () => {
    const { services } = fixtureOf();
    await expect(
      readPlanResources(services, "u", "plans.run.recovery.read", {
        planId: "other",
        runId: "run-1",
      }),
    ).rejects.toThrow();
    const without = fixtureOf({ recovery: undefined });
    await expect(
      readPlanResources(
        without.services,
        "u",
        "plans.run.recovery.read",
        input,
      ),
    ).rejects.toThrow();
  });
});

describe("readPlanControlHistoryRequest", () => {
  it("reads the plan and the optional cursor", () => {
    expect(readPlanControlHistoryRequest({ planId: "p" })).toEqual({
      planId: "p",
      before: null,
    });
    expect(
      readPlanControlHistoryRequest({
        planId: "p",
        includeStartRejections: true,
        beforeRejectionId: "b",
      }),
    ).toEqual({ planId: "p", before: "b" });
  });

  it("refuses a history flag that is not true and a cursor without it", () => {
    expect(() =>
      readPlanControlHistoryRequest({
        planId: "p",
        includeStartRejections: false,
      }),
    ).toThrow();
    expect(() =>
      readPlanControlHistoryRequest({ planId: "p", beforeRejectionId: "b" }),
    ).toThrow();
  });
});
