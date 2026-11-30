import { describe, expect, it } from "vitest";

import { describePlanIssue, planRetryNotice } from "./AgentPlanRetryNotice";

import type { AgentPlanRetry } from "@/definition/AgentPlanRetry";

function retryOf(
  attempts: readonly object[],
  failureClass?: string,
): AgentPlanRetry {
  return { attempts, failureClass } as unknown as AgentPlanRetry;
}

describe("describePlanIssue", () => {
  it("explains a known finding and keeps an unknown one", () => {
    expect(describePlanIssue("todo_open:a")).toBe(
      "todo_open:a: this todo is still open",
    );
    expect(describePlanIssue("something_else")).toBe("something_else");
  });
});

describe("planRetryNotice", () => {
  it("is empty without a failed attempt", () => {
    expect(planRetryNotice(retryOf([]), true)).toBe("");
  });

  it("describes a technical failure of a resumed session", () => {
    const notice = planRetryNotice(
      retryOf([
        { code: "acp_session_resume_failed", failureClass: "infrastructure" },
      ]),
      true,
    );
    expect(notice).toContain("A technical session error ended attempt 1 of 4");
    expect(notice).toContain("continues the earlier native session");
    expect(notice).not.toContain("Error:");
  });

  it("lists the progress of a new session without todos", () => {
    const notice = planRetryNotice(
      retryOf([{ code: "x", failureClass: "infrastructure" }]),
      false,
    );
    expect(notice).toContain("starts a new native session");
    expect(notice).toContain("Commits of the earlier attempt");
    expect(notice).not.toContain("Reconcile");
  });

  it("lists the progress of a new session with todos", () => {
    const notice = planRetryNotice(
      retryOf([{ code: "x", failureClass: "infrastructure" }]),
      false,
      [{ id: "t1", status: "active" }],
    );
    expect(notice).toContain("- t1: active");
  });

  it("returns a form failure with its concrete error and findings", () => {
    const notice = planRetryNotice(
      retryOf(
        [
          {
            code: "plan_full_environment_forbidden",
            issues: ["report_missing"],
          },
        ],
        "form",
      ),
      true,
    );
    expect(notice).toContain("Pages returned this step to you after attempt");
    expect(notice).toContain("Error: Full environment requires");
    expect(notice).toContain("- report_missing: you neither");
  });

  it("falls back to the record class and to the code class", () => {
    const fromRetry = planRetryNotice(
      retryOf([{ code: "unknown_code" }], "form"),
      true,
    );
    expect(fromRetry).toContain("Error: unknown_code");
    const fromCode = planRetryNotice(retryOf([{ code: "unknown_code" }]), true);
    expect(fromCode).toContain("Pages returned this step");
  });
});
