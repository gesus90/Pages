import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";

import {
  resumeBlockFromIssue,
  resumeBlockFromRecovery,
  resumeRefusal,
} from "./AgentPlanResumeBlocks";

import type { AgentPlanControl } from "@/definition/AgentPlanControl";

function controlOf(parts: object): AgentPlanControl {
  return parts as AgentPlanControl;
}

describe("resumeBlockFromIssue", () => {
  it("names the action that lifts a known refusal and the holder", () => {
    expect(resumeBlockFromIssue("plan_workspace_waiting", "run-2")).toEqual({
      code: "plan_workspace_waiting",
      action: "wait",
      holderRunId: "run-2",
    });
  });

  it("falls back to no action without a holder", () => {
    expect(resumeBlockFromIssue("other_code")).toEqual({
      code: "other_code",
      action: "none",
    });
  });
});

describe("resumeBlockFromRecovery", () => {
  it("maps a blocker to its action or to none", () => {
    expect(resumeBlockFromRecovery("run_active").action).toBe("wait");
    expect(resumeBlockFromRecovery("cleanup_unconfirmed").action).toBe(
      "release",
    );
    expect(resumeBlockFromRecovery("unknown" as never).action).toBe("none");
  });
});

describe("resumeRefusal", () => {
  it("refuses an unconfirmed cleanup as a recovery error", () => {
    const error = resumeRefusal(
      controlOf({ resumeBlock: { code: "cleanup_unconfirmed" } }),
    );
    expect(error).toBeInstanceOf(AgentPlanRecoveryError);
  });

  it("uses the issue when no block exists", () => {
    const error = resumeRefusal(
      controlOf({ issue: "plan_workspace_waiting" }),
    ) as AgentError;
    expect(error).toBeInstanceOf(AgentError);
    expect(error.code).toBe("plan_workspace_waiting");
  });

  it("falls back to an unavailable run for unknown or missing codes", () => {
    expect(
      (resumeRefusal(controlOf({ issue: "nope" })) as AgentError).code,
    ).toBe("plan_run_unavailable");
    expect((resumeRefusal(controlOf({})) as AgentError).code).toBe(
      "plan_run_unavailable",
    );
  });
});
