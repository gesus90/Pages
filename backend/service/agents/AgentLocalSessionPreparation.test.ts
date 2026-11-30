import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readPlanSnapshot: vi.fn(),
  loopSessionTerms: vi.fn(),
  planSessionGroup: vi.fn(),
  storedPlanIteration: vi.fn(),
  storedPlanNodeInput: vi.fn(),
  sessionStart: vi.fn(),
}));

vi.mock("./AgentPlanSnapshot", () => ({
  readPlanSnapshot: mocks.readPlanSnapshot,
}));
vi.mock("./loop/AgentPlanLoopSession", () => ({
  loopSessionTerms: mocks.loopSessionTerms,
  planSessionGroup: mocks.planSessionGroup,
}));
vi.mock("./loop/AgentPlanStoredIteration", () => ({
  storedPlanIteration: mocks.storedPlanIteration,
  storedPlanNodeInput: mocks.storedPlanNodeInput,
}));
vi.mock("./sessions/AgentSessionAttempts", () => ({
  sessionStart: mocks.sessionStart,
}));

import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";
import { AgentError } from "@/backend/error/AgentErrors";

import { AgentLocalSessionPreparation } from "./AgentLocalSessionPreparation";

import type { AgentPlanRunRepository } from "@/backend/database/repositories/agent/AgentPlanRunRepository";
import type { LocalSessionLaunch } from "@/backend/agents/local/LocalSessionContracts";
import type { AgentPlanStepStart } from "./AgentPlanStepStart";

const PROMPT = "original prompt";

function launchWith(
  overrides: Record<string, unknown> = {},
): LocalSessionLaunch {
  return {
    runId: "run",
    stepId: "step",
    sessionScopeId: "step",
    attemptId: "attempt",
    userId: "user",
    instanceId: "instance",
    isInstruction: false,
    prompt: PROMPT,
    timeoutMinutes: 7,
    mcp: null,
    resumeSessionId: null,
    ...overrides,
  } as unknown as LocalSessionLaunch;
}

function recordWith(overrides: Record<string, unknown> = {}): unknown {
  return {
    instanceId: "instance",
    attemptId: "attempt",
    dispatchedPromptDigest: planContentDigest(PROMPT),
    requested: { directory: "/work", connectionId: "c1", model: "m1" },
    ...overrides,
  };
}

function runWith(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "run",
    planId: "plan",
    userId: "user",
    stopRequested: false,
    status: "running",
    steps: [{ id: "step", session: recordWith() }],
    ...overrides,
  };
}

let storedRun: unknown;
const prepareStart = vi.fn();

function preparation(): AgentLocalSessionPreparation {
  return new AgentLocalSessionPreparation(
    {
      find: async () => storedRun,
      snapshot: async () => "snapshot",
    } as unknown as AgentPlanRunRepository,
    { prepare: prepareStart } as unknown as AgentPlanStepStart,
  );
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error: unknown) {
    return error instanceof AgentError ? error.code : "other";
  }
  return "none";
}

beforeEach(() => {
  vi.clearAllMocks();
  storedRun = runWith();
  mocks.readPlanSnapshot.mockReturnValue({
    steps: [{ step: { id: "step" } }],
  });
  mocks.storedPlanNodeInput.mockReturnValue({ run: "r", step: "s" });
  mocks.planSessionGroup.mockReturnValue(null);
  mocks.sessionStart.mockReturnValue({ recording: true });
  prepareStart.mockResolvedValue({
    input: {
      directory: "/work",
      agent: { connection: { id: "c1" }, model: "m1" },
    },
    options: { access: "read_only" },
  });
});

describe("prepare", () => {
  it("rebuilds the input from the stored attempt", async () => {
    const result = await preparation().prepare(launchWith(), null);
    expect(result.recording).toEqual({ recording: true });
    expect(result.input).toMatchObject({
      prompt: PROMPT,
      directory: "/work",
      instanceId: "instance",
      options: { access: "read_only", timeoutMinutes: 7 },
      mcp: null,
      resumeSessionId: null,
      resourceContext: {
        planId: "plan",
        runId: "run",
        stepId: "step",
        sessionScopeId: "step",
      },
    });
    expect(result.input.resourceContext).not.toHaveProperty("recoveryRunId");
    expect(result.input.resourceContext).not.toHaveProperty("sourceRunId");
  });

  it("hands the bearer to the Pages tools and names the origin run", async () => {
    storedRun = runWith({ origin: { kind: "resume", runId: "older" } });
    const withTools = launchWith({ mcp: { url: "http://x", tools: null } });
    const result = await preparation().prepare(withTools, "bearer");
    expect(result.input.mcp).toMatchObject({
      url: "http://x",
      token: "bearer",
    });
    expect(result.input.resourceContext).toMatchObject({
      recoveryRunId: "older",
    });
    storedRun = runWith({
      origin: { kind: "other", mode: "native_resume", runId: "src" },
    });
    const native = await preparation().prepare(launchWith(), null);
    expect(native.input.resourceContext).toMatchObject({ sourceRunId: "src" });
  });

  it("uses the session group as scope and skips the digest of an instruction", async () => {
    mocks.planSessionGroup.mockReturnValue("group");
    expect(await codeOf(preparation().prepare(launchWith(), null))).toBe(
      "plan_context_changed",
    );
    const record = recordWith({ dispatchedPromptDigest: "other" });
    storedRun = runWith({ steps: [{ id: "step", session: record }] });
    expect(
      await preparation().prepare(
        launchWith({ isInstruction: true, sessionScopeId: "group" }),
        null,
      ),
    ).toHaveProperty("recording");
  });

  it("needs a bearer when the turn offers Pages tools", async () => {
    expect(
      await codeOf(
        preparation().prepare(
          launchWith({ mcp: { url: "http://x", tools: null } }),
          null,
        ),
      ),
    ).toBe("plan_mcp_unavailable");
  });
});

describe("prepare refusals", () => {
  it("refuses a run that is gone, foreign, stopping or ended", async () => {
    for (const run of [
      null,
      runWith({ userId: "other" }),
      runWith({ stopRequested: true }),
      runWith({ status: "succeeded" }),
    ]) {
      storedRun = run;
      expect(await codeOf(preparation().prepare(launchWith(), null))).toBe(
        "plan_run_unavailable",
      );
    }
  });

  it("refuses a launch that no longer matches the stored attempt", async () => {
    const cases = [
      runWith({ steps: [] }),
      runWith({ steps: [{ id: "step", session: undefined }] }),
      runWith({
        steps: [{ id: "step", session: recordWith({ instanceId: "x" }) }],
      }),
      runWith({
        steps: [
          { id: "step", session: recordWith({ dispatchedPromptDigest: "x" }) },
        ],
      }),
    ];
    for (const run of cases) {
      storedRun = run;
      expect(await codeOf(preparation().prepare(launchWith(), null))).toBe(
        "plan_context_changed",
      );
    }
  });

  it("refuses a missing step, a changed start and a missing recording", async () => {
    mocks.readPlanSnapshot.mockReturnValueOnce({ steps: [] });
    expect(await codeOf(preparation().prepare(launchWith(), null))).toBe(
      "plan_context_changed",
    );
    const changed = [
      { directory: "" },
      { directory: "/other" },
      { connectionId: "c2" },
      { model: "m2" },
    ];
    for (const requested of changed) {
      storedRun = runWith({
        steps: [
          {
            id: "step",
            session: recordWith({
              requested: {
                directory: "/work",
                connectionId: "c1",
                model: "m1",
                ...requested,
              },
            }),
          },
        ],
      });
      expect(await codeOf(preparation().prepare(launchWith(), null))).toBe(
        "plan_context_changed",
      );
    }
    storedRun = runWith();
    mocks.sessionStart.mockReturnValueOnce(null);
    expect(await codeOf(preparation().prepare(launchWith(), null))).toBe(
      "plan_context_changed",
    );
  });
});
