import { describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { eventSessionLink, openEventTurn } from "./AgentPlanEventSession";

import type { AgentPlanGroupSessions } from "../AgentPlanGroupSessions";
import type { NodeRun } from "../AgentPlanStepContext";

function groups(options: {
  readonly isOpen?: boolean;
  readonly closed?: { isConfirmed: boolean } | null;
}): AgentPlanGroupSessions {
  return {
    isOpen: vi.fn(() => options.isOpen ?? false),
    discard: vi.fn(async () => options.closed ?? null),
    link: vi.fn(() => ({ role: "continued", turn: 2, acpSessionId: "acp" })),
  } as unknown as AgentPlanGroupSessions;
}

function node(extra: Partial<NodeRun> = {}): NodeRun {
  return {
    event: null,
    eventMode: null,
    receivesEvents: false,
    retryResumeSessionId: null,
    step: { step: { id: "agent" } },
    ...extra,
  } as unknown as NodeRun;
}

const event = {
  prompt: "news",
  activation: 3,
  sourceStepIds: ["sender"],
};

describe("openEventTurn", () => {
  it("leaves a plain first start alone", async () => {
    const sessions = groups({});
    const run = node({ eventMode: "continued" });

    await openEventTurn(sessions, run, "run/agent");

    expect(run.eventMode).toBeNull();
    expect(sessions.discard).not.toHaveBeenCalled();
  });

  it("opens a clean session for a receiver whose session ended", async () => {
    const sessions = groups({ closed: { isConfirmed: true } });

    await openEventTurn(sessions, node({ receivesEvents: true }), "k");

    expect(sessions.discard).toHaveBeenCalledWith("k");
  });

  it("keeps the session of a receiver that can still take a turn", async () => {
    const sessions = groups({ isOpen: true });

    await openEventTurn(sessions, node({ receivesEvents: true }), "k");

    expect(sessions.discard).not.toHaveBeenCalled();
  });

  it("continues an open session with an event", async () => {
    const run = node({ event });

    await openEventTurn(groups({ isOpen: true }), run, "k");

    expect(run.eventMode).toBe("continued");
  });

  it("continues a session the adapter resumes natively", async () => {
    const run = node({ event, retryResumeSessionId: "native" });

    await openEventTurn(groups({}), run, "k");

    expect(run.eventMode).toBe("continued");
  });

  it("recovers by replacing a session that is gone", async () => {
    const sessions = groups({});
    const run = node({ event });

    await openEventTurn(sessions, run, "k");

    expect(run.eventMode).toBe("recovered");
    expect(sessions.discard).toHaveBeenCalledWith("k");
  });

  it("fails when the replaced session is not confirmed closed", async () => {
    const sessions = groups({ closed: { isConfirmed: false } });

    await expect(
      openEventTurn(sessions, node({ event }), "k"),
    ).rejects.toBeInstanceOf(AgentError);
  });
});

describe("eventSessionLink", () => {
  const terms = { key: "k", adapter: "codex_cli" } as const;

  it("describes a start without an event", () => {
    const sessions = groups({});

    expect(eventSessionLink(sessions, node(), terms)).toEqual({
      activation: 1,
      role: "continued",
      turn: 2,
      acpSessionId: "acp",
      sourceStepId: null,
    });
    expect(sessions.link).toHaveBeenCalledWith(
      "k",
      { groupId: "agent", stepId: "agent", adapter: "codex_cli" },
      undefined,
    );
  });

  it("names a replaced session as recovered", () => {
    const run = node({ event, eventMode: "recovered" });

    expect(eventSessionLink(groups({}), run, terms)).toMatchObject({
      activation: 3,
      role: "recovered",
      sourceStepId: "sender",
    });
  });

  it("passes the resume position on", () => {
    const sessions = groups({});
    const resume = { sessionId: "s", creatorStepId: "agent", turns: 1 };

    eventSessionLink(sessions, node(), { ...terms, resume });

    expect(sessions.link).toHaveBeenCalledWith("k", expect.anything(), resume);
  });
});
