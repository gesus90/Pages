import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanNode } from "@/backend/agents/AgentPlanInput";
import { readPlanContract } from "@/backend/agents/AgentPlanSessionInput";

import { recordRemoteAgentResult } from "./AgentPlanRemoteResult";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { RunnerExecution } from "@/definition/RunnerExecution";

vi.mock("@/backend/agents/AgentPlanInput", () => ({ readPlanNode: vi.fn() }));
vi.mock("@/backend/agents/AgentPlanSessionInput", () => ({
  readPlanContract: vi.fn(),
}));
vi.mock("@/backend/agents/AgentPlanContentDigest", () => ({
  planContentDigest: (text: string) => `digest:${text}`,
}));

const target = {
  kind: "remote",
  connectionId: "conn",
  connectionName: "Host",
  path: "/work",
};

function commandOf(parts: object = {}): RunnerExecution {
  return {
    pagesAccess: 1,
    program: {
      kind: "cli",
      route: { tool: "claude" },
      prompt: "go",
      model: "m",
      reasoningEffort: "low",
      access: "unattended",
      ...parts,
    },
  } as unknown as RunnerExecution;
}

function resultOf(parts: object = {}): AgentPlanStepResult {
  return {
    id: "s1",
    status: "succeeded",
    execution: { target, attemptId: "att" },
    remote: {
      jobId: "job",
      startedAt: "start",
      endedAt: "end",
      closeout: "confirmed",
      sessionId: "plain",
    },
    ...parts,
  } as unknown as AgentPlanStepResult;
}

const snapshot = {
  remoteSteps: [{ step: { id: "s1" }, acceptanceContract: "pinned" }],
};

beforeEach(() => {
  vi.mocked(readPlanNode).mockReset();
  vi.mocked(readPlanNode).mockReturnValue({
    type: "agent",
    configuration: { template: { run: { access: "read_only" } } },
  } as unknown as never);
  vi.mocked(readPlanContract).mockReset();
  vi.mocked(readPlanContract).mockReturnValue("contract" as never);
});

describe("recordRemoteAgentResult", () => {
  it("keeps the result of a command that is no CLI", () => {
    const result = resultOf();
    expect(recordRemoteAgentResult(snapshot, undefined, result)).toBe(result);
    const api = { program: { kind: "api" } } as unknown as RunnerExecution;
    expect(recordRemoteAgentResult(snapshot, api, result)).toBe(result);
  });

  it("requires a remote target and a pinned agent node", () => {
    expect(() =>
      recordRemoteAgentResult(
        snapshot,
        commandOf(),
        resultOf({ execution: undefined }),
      ),
    ).toThrow("Remote CLI execution missing");
    vi.mocked(readPlanNode).mockReturnValue({
      type: "script",
    } as unknown as never);
    expect(() =>
      recordRemoteAgentResult(snapshot, commandOf(), resultOf()),
    ).toThrow("Remote CLI node missing");
    expect(() =>
      recordRemoteAgentResult("bad", commandOf(), resultOf()),
    ).toThrow("Remote CLI node missing");
  });

  it("keeps a result without remote progress or tool", () => {
    const withoutProgress = resultOf({ remote: undefined });
    expect(
      recordRemoteAgentResult(snapshot, commandOf(), withoutProgress),
    ).toBe(withoutProgress);
    const withoutTool = resultOf();
    expect(
      recordRemoteAgentResult(snapshot, commandOf({ route: {} }), withoutTool),
    ).toBe(withoutTool);
  });
});

describe("recordRemoteAgentResult (session record)", () => {
  it("builds the session record of a finished job", () => {
    const recorded = recordRemoteAgentResult(snapshot, commandOf(), resultOf());
    expect(recorded.session).toMatchObject({
      runner: "claude_code",
      mode: "one_shot",
      instanceId: "job",
      attemptId: "att",
      dispatchedPromptDigest: "digest:go",
      sessionId: "plain",
      exit: { code: null, signal: null },
      resultCode: 0,
      contract: "contract",
      acceptance: null,
      requested: { mcp: true, directory: "/work", connectionName: "Host" },
    });
    expect(recorded.session?.effective?.accessPolicy).toMatch(/^read_only v/u);
    expect(recorded.session).not.toHaveProperty("continuationCapabilities");
  });

  it("derives session id, exit and continuation from the progress", () => {
    const remote = {
      jobId: "job",
      outputJournalVersion: 2,
      exitCode: 3,
      signal: "SIGTERM",
      continuation: {
        sessionId: "kept",
        canResume: true,
        tools: ["t"],
        calls: 2,
      },
    };
    const recorded = recordRemoteAgentResult(
      { remoteSteps: [] },
      commandOf(),
      resultOf({ status: "failed", remote }),
    );
    expect(recorded.session).toMatchObject({
      sessionId: "kept",
      exit: { code: 3, signal: "SIGTERM" },
      resultCode: -1,
      continuationCapabilities: {
        canResume: true,
        canLoad: false,
        adapter: "Pages runner claude_code",
      },
      effects: { tools: ["t"], calls: 2 },
    });
    vi.mocked(readPlanNode).mockReturnValue({
      type: "agent",
      configuration: { template: { run: { access: "yolo" } } },
    } as unknown as never);
    const open = recordRemoteAgentResult(snapshot, commandOf(), resultOf());
    expect(open.session?.effective?.accessPolicy).toMatch(/^yolo v/u);
    const bare = recordRemoteAgentResult(
      snapshot,
      commandOf(),
      resultOf({
        remote: { terminal: {}, continuation: { canResume: false } },
      }),
    );
    expect(bare.session?.sessionId).toBeUndefined();
    const terminal = recordRemoteAgentResult(
      snapshot,
      commandOf({ access: undefined }),
      resultOf({
        status: "running",
        remote: { terminal: { sessionId: "term" } },
      }),
    );
    expect(terminal.session).toMatchObject({
      sessionId: "term",
      resultCode: null,
    });
    const journal = recordRemoteAgentResult(
      snapshot,
      commandOf(),
      resultOf({ status: "cancelled", remote: { outputJournalVersion: 2 } }),
    );
    expect(journal.session).toMatchObject({ sessionId: null, resultCode: -1 });
  });

  it("uses no contract when the pinned one cannot be read", () => {
    vi.mocked(readPlanContract).mockImplementation(() => {
      throw new Error("legacy");
    });
    const recorded = recordRemoteAgentResult(snapshot, commandOf(), resultOf());
    expect(recorded.session?.contract).toBeNull();
  });
});
