import { beforeEach, describe, expect, it, vi } from "vitest";

import { readViewWorkspace } from "./AgentSessionViewWorkspace";

import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { AgentSessionWorkspace } from "@/definition/AgentSessionJournal";

const mocks = vi.hoisted(() => ({ readSessionRunBranch: vi.fn() }));

vi.mock("../AgentPlanRunBranchCapture", () => mocks);
vi.mock("@/backend/service/runner/LocalRunnerIdentity", () => ({
  LOCAL_RUNNER_CONNECTION_ID: "local",
}));

type Input = Parameters<typeof readViewWorkspace>[0];

const stored: AgentSessionWorkspace = {
  directory: "/stored",
  git: { state: "branch", branch: "main" },
  checkedAt: "t",
};

function recordOf(
  fields: { directory?: string; startedAt?: string | null } = {},
): AgentPlanSessionRecord {
  return {
    requested: { directory: fields.directory },
    startedAt: fields.startedAt ?? null,
  } as unknown as AgentPlanSessionRecord;
}

function stepOf(
  execution: { kind: string; connectionId?: string } | null,
  path = "/step",
): Input["step"] {
  return {
    execution: execution && { target: execution, workspace: { path } },
  } as unknown as Input["step"];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readSessionRunBranch.mockResolvedValue("branch-result");
});

describe("readViewWorkspace", () => {
  it("shows the stored git state for a remote target", async () => {
    const result = await readViewWorkspace({
      steps: [],
      step: stepOf({ kind: "remote", connectionId: "other" }),
      record: recordOf(),
      stored,
    });
    expect(result.workspace).toBe(stored);
    expect(result.runBranch).toEqual({
      expected: null,
      actual: stored.git,
      check: "missing",
    });
    expect(mocks.readSessionRunBranch).not.toHaveBeenCalled();
  });

  it("returns no run branch without a snapshot or directory", async () => {
    const result = await readViewWorkspace({
      steps: [],
      step: stepOf(null),
      record: recordOf(),
      stored: null,
    });
    expect(result).toEqual({ workspace: null, runBranch: null });
  });

  it("reads the run branch of a local directory and filters steps", async () => {
    const early = { runBranch: { recordedAt: "1" } };
    const late = { runBranch: { recordedAt: "9" } };
    const none = { runBranch: undefined };
    const result = await readViewWorkspace({
      steps: [early, late, none] as unknown as Input["steps"],
      step: stepOf({ kind: "local" }),
      record: recordOf({ directory: "/requested", startedAt: "5" }),
      stored,
    });
    expect(result).toEqual({ workspace: stored, runBranch: "branch-result" });
    const [steps, directory, fallback] = mocks.readSessionRunBranch.mock
      .calls[0] as [unknown[], string, () => Promise<unknown>];
    expect(steps).toEqual([early]);
    expect(directory).toBe("/stored");
    await expect(fallback()).resolves.toEqual(stored.git);
  });

  it("keeps all recorded steps for a session that never started", async () => {
    const late = { runBranch: { recordedAt: "9" } };
    await readViewWorkspace({
      steps: [late] as unknown as Input["steps"],
      step: stepOf({ kind: "remote", connectionId: "local" }),
      record: recordOf({ directory: "/requested" }),
      stored: null,
    });
    const [steps, directory, fallback] = mocks.readSessionRunBranch.mock
      .calls[0] as [unknown[], string, () => Promise<unknown>];
    expect(steps).toEqual([late]);
    expect(directory).toBe("/requested");
    await expect(fallback()).resolves.toEqual({ state: "unreadable" });
  });

  it("falls back to the step workspace path", async () => {
    await readViewWorkspace({
      steps: [],
      step: stepOf({ kind: "local" }, "/step-path"),
      record: recordOf(),
      stored: null,
    });
    expect(mocks.readSessionRunBranch.mock.calls[0]?.[1]).toBe("/step-path");
  });
});
