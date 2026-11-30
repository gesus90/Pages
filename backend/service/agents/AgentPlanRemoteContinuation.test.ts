import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { RUNNER_CONTINUATION_VERSION } from "@/definition/RunnerContinuation";

import { remoteContinuationCommand } from "./AgentPlanRemoteContinuation";

import type { RunnerExecution } from "@/definition/RunnerExecution";

function commandOf(program: object): RunnerExecution {
  return { program } as unknown as RunnerExecution;
}

const writing = commandOf({ kind: "cli", access: "yolo" });

describe("remoteContinuationCommand", () => {
  it("keeps commands that do not write", () => {
    const script = commandOf({ kind: "script" });
    const reading = commandOf({ kind: "cli", access: "read" });
    const terms = { isSupported: true, resumeSessionId: null };

    expect(remoteContinuationCommand(script, terms)).toBe(script);
    expect(remoteContinuationCommand(reading, terms)).toBe(reading);
  });

  it("keeps the command for a runner without support and a new session", () => {
    expect(
      remoteContinuationCommand(writing, {
        isSupported: false,
        resumeSessionId: null,
      }),
    ).toBe(writing);
  });

  it("refuses a retry on a runner without support", () => {
    expect(() =>
      remoteContinuationCommand(writing, {
        isSupported: false,
        resumeSessionId: "s",
      }),
    ).toThrow(new AgentError("acp_session_resume_failed"));
  });

  it("requests continuation with or without a session", () => {
    expect(
      remoteContinuationCommand(writing, {
        isSupported: true,
        resumeSessionId: null,
      }).continuation,
    ).toEqual({ version: RUNNER_CONTINUATION_VERSION });
    expect(
      remoteContinuationCommand(writing, {
        isSupported: true,
        resumeSessionId: "s",
      }).continuation,
    ).toEqual({ version: RUNNER_CONTINUATION_VERSION, resumeSessionId: "s" });
  });
});
