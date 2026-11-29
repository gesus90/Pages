import { expect, it } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { AgentJobAnswerError } from "@/backend/error/AgentJobAnswerError";

import {
  changedEvent,
  failureCode,
  failureText,
  noticeFor,
  NOTICE_TEXTS,
} from "./ConversationReplyNotices";

it("builds every notice text with the agent name", () => {
  expect(NOTICE_TEXTS.agent_inactive("Ada")).toContain("Ada");
  expect(NOTICE_TEXTS.agent_cost_limit("Ada")).toContain("Kostenlimit");
  expect(NOTICE_TEXTS.agent_unavailable("Ada")).toContain("kein Modell");
  expect(NOTICE_TEXTS.agent_failed("Ada")).toContain("fehlgeschlagen");
  expect(NOTICE_TEXTS.round_limit("Ada")).toBe(
    "Abstimmung beendet, Grenze erreicht",
  );
  expect(NOTICE_TEXTS.agent_stopped("Ada")).toContain("gestoppt");
  expect(NOTICE_TEXTS.session_event("Ada")).toBe("");
});

it("announces a changed conversation", () => {
  expect(changedEvent("c1")).toEqual({
    type: "conversation.changed",
    id: "c1",
  });
});

it("maps failures to notices", () => {
  expect(noticeFor(new Error("x"))).toBe("agent_failed");
  expect(noticeFor(new AgentJobAnswerError("failed", "x"))).toBe(
    "agent_failed",
  );
  expect(noticeFor(new AgentEmployeeError("inactive"))).toBe("agent_inactive");
  for (const code of [
    "unavailable",
    "accessUnsupported",
    "accessModeRequired",
    "modelNotAllowed",
  ] as const)
    expect(noticeFor(new AgentEmployeeError(code))).toBe("agent_unavailable");
  expect(noticeFor(new AgentEmployeeError("busy"))).toBe("agent_failed");
});

it("identifies failures for the log", () => {
  expect(
    failureCode(new AgentJobAnswerError("failed", "plan_step_failed")),
  ).toBe("plan_step_failed");
  expect(failureCode(new AgentEmployeeError("busy"))).toBe("busy");
  expect(failureCode(new Error("x"))).toBe("general");
});

it("explains failures that are no job failures with the notice text", () => {
  expect(failureText(new Error("x"), "agent_failed", "Ada")).toBe(
    NOTICE_TEXTS.agent_failed("Ada"),
  );
});

it("explains missing logins", () => {
  for (const code of [
    "cli_not_logged_in",
    "cli_auth_failed",
    "provider_auth_failed",
  ])
    expect(
      failureText(
        new AgentJobAnswerError("failed", code),
        "agent_failed",
        "Ada",
      ),
    ).toBe(`Ada antwortet nicht: Der Agent ist nicht angemeldet (${code}).`);
});

it("explains cancelled jobs", () => {
  expect(
    failureText(
      new AgentJobAnswerError("stopped", "cancelled"),
      "agent_failed",
      "Ada",
    ),
  ).toContain("abgebrochen (cancelled)");
});

it("explains the reason of a failed job", () => {
  const explain = (error: AgentJobAnswerError): string =>
    failureText(error, "agent_failed", "Ada");

  expect(explain(new AgentJobAnswerError("failed", null))).toBe(
    "Ada konnte nicht antworten: Fehler failed.",
  );
  expect(
    explain(
      new AgentJobAnswerError("failed", "agent_tool_not_ready", {
        stage: "start",
        tool: "git",
        toolStatus: "failed",
        diagnostic: "handshake_failed",
      }),
    ),
  ).toBe(
    "Ada konnte nicht antworten: Das Werkzeug git ist nicht bereit (Status failed, Diagnose handshake_failed). Auch der automatische zweite Versuch ist gescheitert.",
  );
  expect(
    explain(
      new AgentJobAnswerError("failed", "agent_tool_not_ready", {
        stage: "turn",
        tool: "git",
        diagnostic: "missing",
      }),
    ),
  ).toContain("(Status unbekannt, Diagnose missing)");
  expect(
    explain(
      new AgentJobAnswerError("failed", "agent_tool_not_ready", {
        stage: "turn",
        tool: "git",
      }),
    ),
  ).toContain("Diagnose unbekannt");
  expect(
    explain(
      new AgentJobAnswerError("failed", "agent_tool_not_ready", {
        stage: "turn",
      }),
    ),
  ).toContain("Fehler agent_tool_not_ready");
  expect(
    explain(
      new AgentJobAnswerError("failed", "plan_step_failed", {
        stage: "turn",
        step: "connect",
        cause: "timeout",
      }),
    ),
  ).toBe(
    "Ada konnte nicht antworten: Fehler plan_step_failed beim Schritt connect, timeout.",
  );
  expect(
    explain(
      new AgentJobAnswerError("failed", "plan_step_failed", { stage: "turn" }),
    ),
  ).toBe(
    "Ada konnte nicht antworten: Fehler plan_step_failed beim Schritt turn.",
  );
  expect(explain(new AgentJobAnswerError("failed", "plan_step_failed"))).toBe(
    "Ada konnte nicht antworten: Fehler plan_step_failed.",
  );
});
