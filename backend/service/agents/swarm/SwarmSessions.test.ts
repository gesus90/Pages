import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { logCaughtError } from "@/backend/logging/Logger";
import { AcpAdmissionTimeoutError } from "@/backend/service/agents/resources/AcpAdmissionRequest";
import { acpRunOptions } from "@/definition/AgentConfiguration";
import { PLAN_SWARM_START_TIMEOUT_MS } from "@/definition/AgentPlanSwarm";

import { SwarmStartError } from "./SwarmPorts";
import { SwarmSessions, swarmTurnOf } from "./SwarmSessions";

import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type {
  PlanSession,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";
import type {
  SwarmSessionDependencies,
  SwarmSessionRequest,
  SwarmSessionScope,
} from "./SwarmSessions";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/definition/AgentConfiguration", async (importOriginal) => {
  const actual = await importOriginal<{
    acpRunOptions: typeof acpRunOptions;
  }>();
  return { ...actual, acpRunOptions: vi.fn(actual.acpRunOptions) };
});

function turnOf(overrides: Partial<PlanSessionTurn> = {}): PlanSessionTurn {
  return {
    output: "answer",
    sessionId: null,
    failure: null,
    errorCode: null,
    endedAt: "now",
    permissionDenials: 0,
    effective: {},
    events: [],
    ...overrides,
  };
}

const MODEL = {
  connectionId: "connection",
  model: "model-x",
  provider: "claude_code",
  reasoningEffort: null,
} as unknown as SwarmSessionRequest["model"];

interface Parts {
  readonly dependencies: SwarmSessionDependencies;
  readonly open: ReturnType<typeof vi.fn>;
  readonly grant: ReturnType<typeof vi.fn>;
  readonly revoke: ReturnType<typeof vi.fn>;
  readonly resolveDefinition: ReturnType<typeof vi.fn>;
  readonly session: PlanSession;
  readonly sessionNext: ReturnType<typeof vi.fn>;
  readonly sessionClose: ReturnType<typeof vi.fn>;
}

function parts(
  capacity?: SwarmSessionDependencies["capacity"],
  withNext = true,
): Parts {
  const sessionNext = vi.fn().mockResolvedValue(turnOf({ output: "second" }));
  const sessionClose = vi.fn().mockResolvedValue(undefined);
  const session = {
    turn: Promise.resolve(turnOf()),
    close: sessionClose,
    ...(withNext ? { next: sessionNext } : {}),
  };
  const open = vi.fn().mockResolvedValue(session);
  const grant = vi.fn().mockResolvedValue({ mcp: true });
  const revoke = vi.fn().mockResolvedValue(undefined);
  const resolveDefinition = vi.fn().mockResolvedValue({
    assignment: { connection: { id: "conn-1", provider: "claude_code" } },
  });
  return {
    dependencies: {
      execution: { open },
      grants: { grant, revoke },
      profiles: { resolveDefinition },
      ...(capacity ? { capacity } : {}),
    },
    open,
    grant,
    revoke,
    resolveDefinition,
    session,
    sessionNext,
    sessionClose,
  };
}

function scopeOf(
  overrides: Partial<SwarmSessionScope> = {},
): SwarmSessionScope {
  return {
    planId: "plan",
    userId: "user",
    runId: "run",
    nodeId: "node",
    projectId: "project",
    directory: "/work",
    deadline: Date.now() + 10 * 60_000,
    beforeStart: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function requestOf(
  overrides: Partial<SwarmSessionRequest> = {},
): SwarmSessionRequest {
  return {
    role: "main",
    model: MODEL,
    access: "read_only",
    prompt: "do it",
    signal: new AbortController().signal,
    todos: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("swarmTurnOf", () => {
  it("keeps a clean turn without failure", () => {
    expect(swarmTurnOf(turnOf())).toEqual({
      output: "answer",
      failure: null,
      errorCode: null,
    });
  });

  it("reports a timeout without an error code", () => {
    expect(swarmTurnOf(turnOf({ failure: "timeout" }))).toMatchObject({
      failure: "timeout",
      errorCode: null,
    });
  });

  it("derives a failure from a denied permission", () => {
    expect(swarmTurnOf(turnOf({ permissionDenials: 1 }))).toEqual({
      output: "answer",
      failure: "failed",
      errorCode: "plan_runner_permission_denied",
    });
  });

  it("keeps an explicit failure and its error code", () => {
    expect(
      swarmTurnOf(
        turnOf({ failure: "cancelled", errorCode: "provider_invalid" }),
      ),
    ).toMatchObject({ failure: "cancelled", errorCode: "provider_invalid" });
  });
});

describe("SwarmSessions.open main", () => {
  it("opens the main session and grants tools", async () => {
    const p = parts();
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    const opened = await sessions.open(requestOf({ access: "yolo" }));
    expect(p.grant).toHaveBeenCalledWith(
      expect.objectContaining({
        stepId: "node",
        swarm: "main",
        swarmMemory: false,
      }),
    );
    const input = p.open.mock.calls[0]?.[0] as {
      readonly prompt: string;
      readonly resourceContext: Record<string, unknown>;
    };
    expect(input.prompt.startsWith("do it\n")).toBe(true);
    expect(input.resourceContext).not.toHaveProperty("admissionDeadlineMs");
    expect(opened.attempt.connectionId).toBe("conn-1");
    await expect(opened.turn).resolves.toMatchObject({ output: "answer" });
  });

  it("enables memory tools and clamps the minutes", async () => {
    const p = parts();
    const sessions = new SwarmSessions(
      p.dependencies,
      scopeOf({ hasMemory: true, deadline: 0 }),
    );
    await sessions.open(requestOf());
    expect(p.grant).toHaveBeenCalledWith(
      expect.objectContaining({ swarmMemory: true, lifetimeMs: 60_000 }),
    );
  });

  it("rejects an earlier access value and revokes", async () => {
    const p = parts();
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await expect(
      sessions.open(requestOf({ access: "workspace_write" as never })),
    ).rejects.toBeInstanceOf(AgentError);
    expect(p.revoke).toHaveBeenCalledWith("run", "node");
  });

  it("rejects a provider that is not ACP", async () => {
    const p = parts();
    p.resolveDefinition.mockResolvedValue({
      assignment: { connection: { id: "c", provider: "openai_api" } },
    });
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await expect(sessions.open(requestOf())).rejects.toMatchObject({
      code: "provider_invalid",
    });
  });

  it("logs a failing revoke and rethrows the start error", async () => {
    const p = parts();
    p.open.mockRejectedValue(new Error("boom"));
    p.revoke.mockRejectedValue(new Error("revoke"));
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await expect(sessions.open(requestOf())).rejects.toThrow("boom");
    expect(logCaughtError).toHaveBeenCalledWith(
      "SwarmSessions",
      expect.any(Error),
    );
  });
});

describe("SwarmSessions.open helper", () => {
  const worker = { role: "worker", workerId: "H1" } as const;

  it("refuses a helper without a spare place", async () => {
    const p = parts(() => ({ limit: 3, active: 2 }));
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await expect(sessions.open(requestOf(worker))).rejects.toMatchObject({
      reason: "acp_worker_limit",
    });
  });

  it("opens a helper with an admission deadline", async () => {
    const p = parts(() => ({ limit: 5, active: 1 }));
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await sessions.open(requestOf(worker));
    const input = p.open.mock.calls[0]?.[0] as {
      readonly resourceContext: Record<string, unknown>;
    };
    expect(input.resourceContext.admissionDeadlineMs).toBe(
      PLAN_SWARM_START_TIMEOUT_MS,
    );
    expect(p.grant).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: "node::H1", swarm: "worker" }),
    );
  });

  it("opens a helper without a worker id and without a scheduler", async () => {
    const p = parts();
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await sessions.open(requestOf({ role: "worker" }));
    expect(p.grant).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: "node::" }),
    );
  });

  it.each([
    [new SwarmStartError("cli_not_logged_in"), "cli_not_logged_in"],
    [new AcpAdmissionTimeoutError(), "acp_capacity"],
    [new AgentError("provider_invalid"), "provider_invalid"],
    [
      new AgentExecutionError("agent_execution_unavailable" as never),
      "agent_execution_unavailable",
    ],
    [new Error("other"), "swarm_worker_start_failed"],
  ])("maps a helper start failure to a reason", async (error, reason) => {
    const p = parts();
    p.open.mockRejectedValue(error);
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await expect(sessions.open(requestOf(worker))).rejects.toMatchObject({
      reason,
    });
  });

  it("rethrows the original error of an aborted helper", async () => {
    const p = parts();
    const controller = new AbortController();
    controller.abort();
    p.open.mockRejectedValue(new Error("aborted"));
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await expect(
      sessions.open(requestOf({ ...worker, signal: controller.signal })),
    ).rejects.toThrow("aborted");
  });
});

describe("opened session", () => {
  it("runs a further prompt as the next turn", async () => {
    const p = parts();
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    const opened = await sessions.open(requestOf());
    const turn = await opened.next("again", new AbortController().signal);
    expect(turn.output).toBe("second");
    expect(p.sessionNext.mock.calls[0]?.[0]).toMatchObject({
      userId: "user",
      directory: "/work",
    });
  });

  it("refuses a further prompt when the session cannot continue", async () => {
    const p = parts(undefined, false);
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    const opened = await sessions.open(requestOf());
    await expect(
      opened.next("again", new AbortController().signal),
    ).rejects.toMatchObject({ code: "plan_session_unavailable" });
  });

  it("closes the session and revokes its access", async () => {
    const p = parts();
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    const opened = await sessions.open(requestOf());
    await opened.close();
    expect(p.sessionClose).toHaveBeenCalledTimes(1);
    expect(p.revoke).toHaveBeenCalledWith("run", "node");
  });

  it("logs failures while closing and never throws", async () => {
    const p = parts();
    p.sessionClose.mockRejectedValue(new Error("close"));
    p.revoke.mockRejectedValue(new Error("revoke"));
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    const opened = await sessions.open(requestOf());
    await expect(opened.close()).resolves.toBeUndefined();
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });
});

describe("run options", () => {
  it("falls back to read-only options when the configuration has none", async () => {
    const p = parts();
    vi.mocked(acpRunOptions).mockReturnValueOnce(
      undefined as unknown as ReturnType<typeof acpRunOptions>,
    );
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await sessions.open(requestOf());
    const input = p.open.mock.calls[0]?.[0] as {
      readonly options: { readonly access: string };
    };
    expect(input.options.access).toBe("read_only");
  });
});

describe("session observer", () => {
  it("accepts the started and identified signals", async () => {
    const p = parts();
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    const opened = await sessions.open(requestOf());
    const observer = p.open.mock.calls[0]?.[2] as {
      readonly started: () => void;
      readonly identified: () => void;
    };
    expect(observer.started()).toBeUndefined();
    expect(observer.identified()).toBeUndefined();
    await opened.next("again", new AbortController().signal);
  });
});

interface SessionJournal {
  readonly update: (update: SessionUpdate) => void;
  readonly prompted: () => void;
  readonly closed: () => void;
}

describe("session journal", () => {
  async function journalOf(
    todos: SwarmSessionRequest["todos"],
  ): Promise<SessionJournal> {
    const p = parts();
    const sessions = new SwarmSessions(p.dependencies, scopeOf());
    await sessions.open(requestOf({ todos }));
    const call: unknown = p.open.mock.calls[0]?.[0];
    return (call as { readonly journal: SessionJournal }).journal;
  }

  it("reports the newest plan as the TODO list", async () => {
    const todos = vi.fn();
    const journal = await journalOf(todos);
    const update: SessionUpdate = {
      sessionUpdate: "plan",
      entries: [{ content: "step", status: "pending", priority: "medium" }],
    };
    journal.update(update);
    expect(todos).toHaveBeenCalledTimes(1);
    expect(todos.mock.calls[0]?.[0]).toHaveLength(1);
  });

  it("ignores other updates and the no-op hooks", async () => {
    const todos = vi.fn();
    const journal = await journalOf(todos);
    const update: SessionUpdate = {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "x" },
    };
    journal.update(update);
    journal.prompted();
    journal.closed();
    expect(todos).not.toHaveBeenCalled();
  });
});
