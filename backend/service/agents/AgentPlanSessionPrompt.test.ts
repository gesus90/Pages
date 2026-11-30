import { describe, expect, it, vi } from "vitest";

import {
  buildPlanSessionInput,
  planRequestPrompt,
  planRetryGroupResume,
} from "./AgentPlanSessionPrompt";
import { planRecoveryTerms } from "./recovery/AgentPlanRecoveryPrompt";
import { readSessionRunBranch } from "./AgentPlanRunBranchCapture";
import { planSessionReach } from "./AgentPlanSessionAccess";
import { planRetryNotice } from "./AgentPlanRetryNotice";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

vi.mock("./AgentPlanContract", () => ({
  renderPlanAssignment: vi.fn(
    (input: { acceptanceScope: string }) => `ASSIGN(${input.acceptanceScope})`,
  ),
}));
vi.mock("./AgentPlanRunBranchCapture", () => ({
  readSessionRunBranch: vi.fn(async () => "branch"),
}));
vi.mock("./AgentPlanRetryNotice", () => ({
  planRetryNotice: vi.fn(() => "RETRY;"),
}));
vi.mock("./AgentPlanSessionAccess", () => ({
  planSessionReach: vi.fn(() => "write"),
}));
vi.mock("./AgentPlanSessionRecords", () => ({
  runnerLabel: vi.fn(() => "label"),
}));
vi.mock("./recovery/AgentPlanRecoveryPrompt", () => ({
  planRecoveryTerms: vi.fn(() => ({ note: "NOTE;", resumeSessionId: null })),
}));
vi.mock("./loop/AgentPlanLoopSession", () => ({
  planTurnScope: vi.fn(() => "SCOPE;"),
}));
vi.mock("./sessions/AgentSessionAttempts", () => ({
  sessionStart: vi.fn(() => null),
}));

function nodeOf(overrides: object = {}): never {
  return double({
    run: { id: "run", planId: "plan", steps: [], origin: undefined },
    step: { step: { id: "step", instruction: "own" }, groupId: undefined },
    snapshot: {},
    retry: undefined,
    retryResumeSessionId: null,
    event: null,
    eventMode: null,
    sessionGroup: undefined,
    loop: undefined,
    record: null,
    ...overrides,
  });
}

function preparedOf(overrides: object = {}): never {
  return double({
    input: {
      prompt: "BODY",
      directory: "/dir",
      agent: { connection: { provider: "claude" } },
      github: undefined,
    },
    options: {},
    instruction: undefined,
    ...overrides,
  });
}

const termsDouble = { contract: {}, mcp: null, instanceId: "inst" };
const terms = double(termsDouble);

function dependencies(
  progress?: () => Promise<never[]>,
  pin = vi.fn(async () => {}),
): never {
  return double({
    pin,
    progress,
    journal: vi.fn(() => "journal"),
  });
}

describe("planRequestPrompt", () => {
  it("joins notice, recovery note and prompt", () => {
    expect(planRequestPrompt(nodeOf(), preparedOf())).toBe("NOTE;BODY");
    vi.mocked(planRetryNotice).mockReturnValue("RETRY;");
    expect(
      planRequestPrompt(nodeOf({ retry: { state: "running" } }), preparedOf()),
    ).toBe("RETRY;NOTE;BODY");
    expect(
      planRequestPrompt(nodeOf({ retry: { state: "waiting" } }), preparedOf()),
    ).toBe("NOTE;BODY");
  });
});

describe("buildPlanSessionInput", () => {
  it("requires a directory", async () => {
    const prepared = preparedOf({
      input: { prompt: "x", directory: null, agent: {} },
    });
    await expect(
      buildPlanSessionInput(nodeOf(), prepared, terms, dependencies()),
    ).rejects.toThrow();
  });

  it("builds a plain node input and pins the prompt", async () => {
    const pin = vi.fn(async () => {});
    const result = await buildPlanSessionInput(
      nodeOf(),
      preparedOf(),
      terms,
      dependencies(undefined, pin),
    );
    expect(result.prompt).toBe("NOTE;SCOPE;BODY\n\nASSIGN(node)");
    expect(result.acceptanceInstruction).toBe("own");
    expect(result.resumeSessionId).toBeNull();
    expect(result.resourceContext).toEqual({
      planId: "plan",
      runId: "run",
      stepId: "step",
      sessionScopeId: "step",
    });
    expect(pin).toHaveBeenCalledWith(result.prompt);
    expect(readSessionRunBranch).toHaveBeenCalledWith([], "/dir");
  });

  it("renders a group assignment for a read-only provider with GitHub", async () => {
    vi.mocked(planSessionReach).mockReturnValue("read");
    const result = await buildPlanSessionInput(
      nodeOf({
        step: { step: { id: "s", instruction: "own" }, groupId: "g" },
        record: { id: "r" },
        sessionGroup: "grp",
      }),
      preparedOf({
        instruction: "prepared",
        input: {
          prompt: "BODY",
          directory: "/dir",
          agent: { connection: { provider: "claude" } },
          github: {},
        },
      }),
      double({ ...termsDouble, mcp: {} }),
      dependencies(),
    );
    expect(result.prompt).toContain("ASSIGN(group)");
    expect(result.acceptanceInstruction).toBe("prepared");
    expect(result.resourceContext?.sessionScopeId).toBe("grp");
  });
});

describe("buildPlanSessionInput retries and events", () => {
  it("reads progress for a running retry without a resume session", async () => {
    const progress = vi.fn(async () => []);
    await buildPlanSessionInput(
      nodeOf({ retry: { state: "running" } }),
      preparedOf(),
      terms,
      dependencies(progress),
    );
    expect(progress).toHaveBeenCalled();
    expect(planRetryNotice).toHaveBeenCalledWith(
      { state: "running" },
      false,
      [],
    );
  });

  it("defaults progress when the reader is missing or a session resumes", async () => {
    await buildPlanSessionInput(
      nodeOf({ retry: { state: "running" } }),
      preparedOf(),
      terms,
      dependencies(),
    );
    const progress = vi.fn(async () => []);
    vi.mocked(planRecoveryTerms).mockReturnValue({
      note: "",
      resumeSessionId: "resume",
    });
    const result = await buildPlanSessionInput(
      nodeOf({ retry: { state: "running" } }),
      preparedOf(),
      terms,
      dependencies(progress),
    );
    expect(progress).not.toHaveBeenCalled();
    expect(result.resumeSessionId).toBe("resume");
  });

  it("falls back to the retry resume session and records resume origins", async () => {
    vi.mocked(planRecoveryTerms).mockReturnValue(double({ note: "" }));
    const result = await buildPlanSessionInput(
      nodeOf({
        retryResumeSessionId: "retry-session",
        run: {
          id: "run",
          planId: "plan",
          steps: [],
          origin: { kind: "resume", mode: "native_resume", runId: "old" },
        },
      }),
      preparedOf(),
      terms,
      dependencies(),
    );
    expect(result.resumeSessionId).toBe("retry-session");
    expect(result.resourceContext).toMatchObject({
      recoveryRunId: "old",
      sourceRunId: "old",
    });
  });

  it("uses the event prompt for continued and new sessions", async () => {
    const event = { prompt: "EVENT" };
    const continued = await buildPlanSessionInput(
      nodeOf({ event, eventMode: "continued" }),
      preparedOf(),
      terms,
      dependencies(),
    );
    expect(continued.prompt).toContain("follow-up turn");
    expect(continued.prompt).toContain("EVENT");
    const fresh = await buildPlanSessionInput(
      nodeOf({ event, eventMode: "new" }),
      preparedOf(),
      terms,
      dependencies(),
    );
    expect(fresh.prompt).toContain("NEW session");
    expect(fresh.prompt).toContain("BODY");
    expect(fresh.prompt).toContain("EVENT");
  });
});

describe("planRetryGroupResume", () => {
  it("returns undefined without a complete retry position", () => {
    expect(planRetryGroupResume(nodeOf())).toBeUndefined();
    expect(
      planRetryGroupResume(
        nodeOf({ sessionGroup: "g", retryResumeSessionId: "s" }),
      ),
    ).toBeUndefined();
  });

  it("returns the shared session position", () => {
    expect(
      planRetryGroupResume(
        nodeOf({
          sessionGroup: "g",
          retryResumeSessionId: "s",
          retryGroup: { creatorStepId: "c", turn: 3 },
        }),
      ),
    ).toEqual({ sessionId: "s", creatorStepId: "c", turns: 3 });
  });
});
