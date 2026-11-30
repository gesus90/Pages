import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { readPlanCheckpoint } from "./AgentPlanCheckpointRead";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanCheckpoint } from "@/definition/AgentPlanRecovery";
import type { AgentPlanScriptRun } from "@/definition/AgentPlanScript";
import type { ReadableRun } from "./diagnosis/AgentPlanRunTeamReader";
import type { RunReadingPlans } from "./diagnosis/RunReading";
import type { AgentPlanRecoveryService } from "./recovery/AgentPlanRecoveryService";

const RUN: AgentPlanRun = {
  id: "run",
  planId: "plan",
  planName: "Plan",
  planRevision: 1,
  userId: "executor",
  startedAt: "2026-01-01T00:00:00Z",
  status: "failed",
  stopRequested: false,
  steps: [],
};

const SCRIPT: AgentPlanScriptRun = {
  attemptId: "attempt",
  instanceId: "instance",
  interpreterProfileId: "bash",
  directory: "/work",
  userId: "u",
  uid: 1,
  gid: 1,
  processId: 5,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
  exitCode: 0,
  signal: null,
  failure: null,
  closeout: "confirmed",
  stdout: null,
  stderr: "",
};

function checkpoint(
  result: Partial<AgentPlanCheckpoint["result"]> = {},
  session: AgentPlanCheckpoint["session"] = null,
): AgentPlanCheckpoint {
  return {
    schemaVersion: 1,
    runId: "run",
    planId: "plan",
    planRevision: 1,
    stepId: "step",
    completedAt: "2026-01-01T00:00:00Z",
    snapshotDigest: "d",
    workflow: { engine: "pages", runId: null },
    completedStepIds: [],
    pendingStepIds: [],
    dependencies: [],
    inputs: [],
    configurationDigest: "c",
    workspaceDigest: "w",
    context: {
      groupId: null,
      agentId: null,
      agentRevision: null,
      connectionId: null,
      provider: null,
      model: null,
      workspaceIds: [],
    },
    dispatchedPromptDigest: null,
    result: {
      output: "all fine",
      isOutputReduced: false,
      outputDigest: "o",
      technical: { resultCode: 0, closeout: null },
      acceptance: null,
      ...result,
    },
    session,
    version: 2,
    runRevision: 4,
  };
}

function plans(hiddenFields: readonly string[] = []): RunReadingPlans {
  const readable: ReadableRun = {
    run: RUN,
    startedBy: { id: "executor", displayName: "Executor" },
    hiddenFields,
    hiddenSources: [],
  };
  return { run: async () => RUN, readableRun: async () => readable };
}

function recovery(
  found: AgentPlanCheckpoint | null,
): Pick<AgentPlanRecoveryService, "checkpoint"> {
  return { checkpoint: async () => found };
}

const INPUT = { planId: "plan", runId: "run" };

async function read(
  found: AgentPlanCheckpoint | null,
  input: unknown = INPUT,
  readers: RunReadingPlans = plans(),
): Promise<unknown> {
  return readPlanCheckpoint(readers, recovery(found), "executor", input);
}

function content(result: unknown): unknown {
  if (
    typeof result !== "object" ||
    result === null ||
    !("checkpoint" in result) ||
    typeof result.checkpoint !== "object" ||
    result.checkpoint === null ||
    !("content" in result.checkpoint) ||
    typeof result.checkpoint.content !== "string"
  )
    throw new Error("Expected checkpoint content");
  const parsed: unknown = JSON.parse(result.checkpoint.content);
  return parsed;
}

async function failureOf(action: Promise<unknown>): Promise<string> {
  try {
    await action;
  } catch (error: unknown) {
    if (error instanceof AgentOperationError) return error.code;
    throw error;
  }
  return "none";
}

describe("readPlanCheckpoint", () => {
  it("returns an empty read when the run has no checkpoint", async () => {
    expect(await read(null)).toEqual({
      checkpoint: null,
      startedBy: { id: "executor", displayName: "Executor" },
      hiddenFields: [],
    });
  });

  it("projects the checkpoint and keeps clean text unfiltered", async () => {
    const result = await read(
      checkpoint(
        { script: SCRIPT },
        {
          attemptId: "attempt",
          instanceId: "instance",
          sessionId: "native-session",
          capabilities: null,
        },
      ),
      { ...INPUT, version: 2 },
    );
    expect(result).toMatchObject({ checkpoint: { version: 2 } });
    expect(content(result)).toMatchObject({
      result: { output: "all fine", script: { attemptId: "attempt" } },
      session: { attemptId: "attempt", capabilities: null },
    });
    expect(JSON.stringify(content(result))).not.toContain("native-session");
    expect(JSON.stringify(content(result))).not.toContain('"processId"');
    expect(result).not.toHaveProperty("checkpoint.isFiltered", true);
  });

  it("redacts credential text and marks the output as reduced", async () => {
    const result = await read(checkpoint({ output: "password=hunter2 done" }));
    expect(JSON.stringify(content(result))).not.toContain("hunter2");
    expect(content(result)).toMatchObject({
      result: { isOutputReduced: true },
    });
    expect(result).toMatchObject({ checkpoint: { isFiltered: true } });
  });

  it("filters nested text and keeps a checkpoint without output", async () => {
    const result = await read({
      ...checkpoint({ output: null }),
      completedStepIds: ["api_key=abc12345secret"],
    });
    expect(JSON.stringify(content(result))).not.toContain("abc12345secret");
    expect(content(result)).toMatchObject({ result: { output: null } });
    expect(result).toMatchObject({ checkpoint: { isFiltered: true } });
  });

  it("withholds the content from a reader who may not see every field", async () => {
    const result = await read(checkpoint(), INPUT, plans(["ticket"]));
    expect(result).toEqual({
      checkpoint: { version: 2, isFiltered: true },
      startedBy: { id: "executor", displayName: "Executor" },
      hiddenFields: ["ticket", "checkpoint.content"],
    });
  });

  it("reads the run of the executor without a team-wide rule", async () => {
    const result = await read(null, INPUT, { run: async () => RUN });
    expect(result).toMatchObject({
      startedBy: { id: "executor", displayName: "executor" },
    });
  });

  it("splits a read into chunks when a size is requested", async () => {
    const result = await read(checkpoint(), { ...INPUT, maxBytes: 2048 });
    expect(result).toMatchObject({ chunk: { offsetBytes: 0 } });
  });

  it.each([
    ["a missing plan", {}],
    ["an unknown field", { ...INPUT, extra: 1 }],
    ["a text version", { ...INPUT, version: "1" }],
    ["a fractional version", { ...INPUT, version: 1.5 }],
    ["a version below one", { ...INPUT, version: 0 }],
  ])("refuses %s", async (name, input) => {
    expect(await failureOf(read(null, input))).toBe("INVALID_REQUEST");
  });

  it("refuses a plan that does not own the run", async () => {
    expect(await failureOf(read(null, { ...INPUT, planId: "other" }))).toBe(
      "NOT_FOUND",
    );
  });

  it.each([
    ["another run", { ...checkpoint(), runId: "other" }],
    ["another plan", { ...checkpoint(), planId: "other" }],
  ])("refuses a checkpoint of %s", async (name, found) => {
    expect(await failureOf(read(found))).toBe("NOT_FOUND");
  });

  it("refuses a checkpoint that cannot be serialized", async () => {
    const unserializable = { ...checkpoint(), toJSON: () => undefined };
    expect(await failureOf(read(unserializable))).toBe("INVALID_REQUEST");
  });
});
