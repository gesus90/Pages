import { describe, expect, it } from "vitest";

import {
  agentRunErrorHint,
  classifyAgentRunError,
  classifyAgentRunErrorCode,
  UNKNOWN_ERROR_CODE,
} from "./AgentRunErrorClassifier";

describe("classifyAgentRunErrorCode", () => {
  it.each([
    ["plan_model_unavailable", "model"],
    ["agent_tool_not_ready", "tool_missing"],
    ["plan_script_timeout", "timeout"],
    ["plan_workspace_waiting", "workspace_busy"],
    ["plan_access_denied", "permission"],
    ["plan_cycle", "plan_invalid"],
    ["plan_runner_lost", "process_crash"],
    ["plan_remote_unavailable", "runner_unavailable"],
    ["plan_acceptance_failed", "acceptance_failed"],
  ])("names the exact code %s as %s", (code, errorClass) => {
    expect(classifyAgentRunErrorCode(code)).toBe(errorClass);
  });

  it.each([
    ["plan_git_closeout_dirty", "git"],
    ["provider_down", "model"],
    ["api_key_missing", "model"],
    ["reasoning_effort_bad", "model"],
    ["cli_missing", "tool_missing"],
    ["plan_script_exit", "process_crash"],
    ["plan_claude_acp_session_failed", "process_crash"],
    ["opencode_acp_session_failed", "process_crash"],
    ["acp_session_resume_failed", "process_crash"],
    ["plan_runner_session_failed", "process_crash"],
    ["plan_loop_session_lost", "process_crash"],
    ["plan_loop_empty", "plan_invalid"],
    ["plan_stack_deep", "plan_invalid"],
    ["plan_decision_none", "plan_invalid"],
    ["plan_event_prompt_long", "plan_invalid"],
    ["plan_asset_gone", "plan_invalid"],
    ["parameter_bad", "plan_invalid"],
    ["plan_json_invalid", "plan_invalid"],
    ["workspace_in_use", "workspace_busy"],
    ["workspace_write_denied", "permission"],
    ["workspace_missing", "plan_invalid"],
  ])("names the family member %s as %s", (code, errorClass) => {
    expect(classifyAgentRunErrorCode(code)).toBe(errorClass);
  });

  it("falls back to unknown", () => {
    expect(classifyAgentRunErrorCode("something_else")).toBe("unknown");
  });
});

describe("classifyAgentRunError", () => {
  it("uses the catalogue message of a known code", () => {
    const result = classifyAgentRunError(" plan_access_denied ");

    expect(result.errorCode).toBe("plan_access_denied");
    expect(result.errorClass).toBe("permission");
    expect(result.errorHint).toBe(agentRunErrorHint("permission"));
    expect(result.errorMessage).not.toBe(
      "The executing account lacks a permission.",
    );
  });

  it("uses the class message of a code without catalogue entry", () => {
    expect(classifyAgentRunError("plan_script_io")).toMatchObject({
      errorClass: "process_crash",
      errorCode: "plan_script_io",
    });
  });

  it.each([null, undefined, "", "free text of an old record"])(
    "treats %j as unknown",
    (error) => {
      expect(classifyAgentRunError(error)).toMatchObject({
        errorClass: "unknown",
        errorCode: UNKNOWN_ERROR_CODE,
        errorMessage: "The failure has no known class.",
      });
    },
  );
});
