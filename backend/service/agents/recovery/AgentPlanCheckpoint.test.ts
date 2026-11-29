import { describe, expect, it } from "vitest";

import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";

import { createPlanCheckpoint } from "./AgentPlanCheckpoint";
import {
  planScript,
  planStep,
  runOf,
  savedPlan,
  scriptRun,
  sessionRecord,
  stepResult,
  stepSnapshot,
  workspace,
} from "./AgentPlanRecoveryTestFixture";

import type { AgentPlanBinding, AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanSnapshot } from "../AgentPlanSnapshot";

const EDGE = {
  from: "before",
  to: "step",
  fromPort: "flow-out",
  toPort: "flow-in",
};

function succeededRun(
  overrides: Partial<AgentPlanRun["steps"][number]> = {},
): AgentPlanRun {
  return runOf({
    id: "run-1",
    planId: "plan-1",
    planRevision: 4,
    steps: [
      stepResult({ id: "before", status: "succeeded" }),
      stepResult({
        id: "step",
        status: "succeeded",
        output: "out",
        ...overrides,
      }),
      stepResult({ id: "after", status: "waiting" }),
    ],
  });
}

function agentSnapshot(
  overrides: Parameters<typeof stepSnapshot>[0] = {},
): AgentPlanSnapshot {
  return {
    plan: savedPlan({ edges: [EDGE] }),
    steps: [stepSnapshot(overrides)],
  };
}

const plain: AgentPlanSnapshot = { plan: savedPlan(), steps: [] };

describe("createPlanCheckpoint refusal", () => {
  it("refuses a step that is missing or has not succeeded", () => {
    const snapshot = agentSnapshot();
    const run = runOf({ steps: [stepResult({ status: "failed" })] });

    expect(() => createPlanCheckpoint(run, snapshot, "step")).toThrow(
      expect.objectContaining({ code: "checkpoint_invalid" }),
    );
    expect(() => createPlanCheckpoint(run, snapshot, "unknown")).toThrow(
      expect.objectContaining({ code: "checkpoint_invalid" }),
    );
  });
});

describe("createPlanCheckpoint identity and graph", () => {
  it("records the run, its progress and the state of the dependencies", () => {
    const snapshot = agentSnapshot();
    const run = succeededRun();

    const checkpoint = createPlanCheckpoint(run, snapshot, "step");

    expect(checkpoint).toMatchObject({
      schemaVersion: 1,
      runId: "run-1",
      planId: "plan-1",
      planRevision: 4,
      stepId: "step",
      snapshotDigest: planContentDigest(snapshot),
      workflow: { engine: "pages", runId: null },
      completedStepIds: ["before", "step"],
      pendingStepIds: ["after"],
      dependencies: [{ stepId: "before", status: "succeeded" }],
      dispatchedPromptDigest: null,
      session: null,
    });
    expect(Date.parse(checkpoint.completedAt)).not.toBeNaN();
  });

  it("calls a dependency without a result unknown", () => {
    const snapshot: AgentPlanSnapshot = {
      plan: savedPlan({ edges: [{ ...EDGE, from: "ghost" }] }),
      steps: [stepSnapshot()],
    };

    const checkpoint = createPlanCheckpoint(succeededRun(), snapshot, "step");

    expect(checkpoint.dependencies).toEqual([
      { stepId: "ghost", status: "unknown" },
    ]);
  });
});

describe("createPlanCheckpoint of an agent step", () => {
  const bindings: Readonly<Record<string, AgentPlanBinding>> = {
    fixed: { kind: "literal", value: { type: "text", text: "text" } },
    source: { kind: "source", nodeId: "node-1" },
    stack: { kind: "stack", stackId: "stack-1", output: "count" },
    port: { kind: "port", nodeId: "node-2", port: "value-out" },
    result: { kind: "result", stepId: "step-1" },
    previous: { kind: "previous", stepId: "step-2" },
  };

  it("lists its bindings with the node they reference", () => {
    const snapshot = agentSnapshot({ step: planStep({ bindings }) });

    const checkpoint = createPlanCheckpoint(succeededRun(), snapshot, "step");

    expect(
      checkpoint.inputs.map(({ name, kind, reference }) => [
        name,
        kind,
        reference,
      ]),
    ).toEqual([
      ["fixed", "literal", null],
      ["source", "source", "node-1"],
      ["stack", "stack", "stack-1"],
      ["port", "port", "node-2"],
      ["result", "result", "step-1"],
      ["previous", "previous", "step-2"],
    ]);
    expect(checkpoint.inputs[0]?.digest).toBe(
      planContentDigest(bindings["fixed"]),
    );
  });

  it("digests the configuration and the workspace of the agent", () => {
    const snapshot = agentSnapshot();
    const [step] = snapshot.steps;

    const checkpoint = createPlanCheckpoint(succeededRun(), snapshot, "step");

    expect(checkpoint.configurationDigest).toBe(
      planContentDigest({
        agentId: "agent",
        revision: 3,
        template: step?.template,
        provider: "codex_cli",
        model: "model",
        reasoningEffort: null,
        connectionId: null,
      }),
    );
    expect(checkpoint.workspaceDigest).toBe(
      planContentDigest({
        workspace: workspace(),
        directory: workspace(),
        references: [],
      }),
    );
  });

  it("describes the context with the workspaces it used once each", () => {
    const base = stepSnapshot();
    const snapshot = agentSnapshot({
      groupId: "group",
      connectionId: "step-connection",
      prepared: {
        ...base.prepared,
        references: [workspace("reference"), workspace("workspace")],
        directory: workspace("directory"),
      },
    });

    const { context } = createPlanCheckpoint(succeededRun(), snapshot, "step");

    expect(context).toEqual({
      groupId: "group",
      agentId: "agent",
      agentRevision: 3,
      connectionId: "step-connection",
      provider: "codex_cli",
      model: "model",
      workspaceIds: ["workspace", "reference", "directory"],
    });
  });

  it("takes the connection of the session when the node names none", () => {
    const run = succeededRun({ session: sessionRecord() });

    const { context } = createPlanCheckpoint(run, agentSnapshot(), "step");

    expect(context.connectionId).toBe("connection");
    expect(context.groupId).toBeNull();
  });

  it("has no connection or directory without a session or an ACP provider", () => {
    const base = stepSnapshot();
    const snapshot = agentSnapshot({
      provider: "openai",
      prepared: { ...base.prepared, references: [workspace("reference")] },
    });

    const { context } = createPlanCheckpoint(succeededRun(), snapshot, "step");

    expect(context.connectionId).toBeNull();
    expect(context.workspaceIds).toEqual(["workspace", "reference"]);
  });
});

describe("createPlanCheckpoint of a script step", () => {
  it("digests the script, its interpreter and its workspace", () => {
    const script = {
      step: planScript({
        bindings: { input: { kind: "result", stepId: "before" } },
      }),
      interpreter: { id: "profile", name: "Shell", path: "/bin/sh" },
      workspace: workspace("script-workspace"),
      inputs: {},
      taskIds: [],
    };
    const snapshot: AgentPlanSnapshot = {
      plan: savedPlan({ edges: [EDGE] }),
      steps: [],
      scripts: [script],
    };

    const checkpoint = createPlanCheckpoint(succeededRun(), snapshot, "step");

    expect(checkpoint.inputs).toEqual([
      {
        name: "input",
        kind: "result",
        reference: "before",
        digest: planContentDigest({ kind: "result", stepId: "before" }),
      },
    ]);
    expect(checkpoint.configurationDigest).toBe(
      planContentDigest({ step: script.step, interpreter: script.interpreter }),
    );
    expect(checkpoint.workspaceDigest).toBe(
      planContentDigest(workspace("script-workspace")),
    );
    expect(checkpoint.context.agentId).toBeNull();
  });
});

describe("createPlanCheckpoint without a node snapshot", () => {
  it("falls back to the workspace of the plan and an empty context", () => {
    const snapshot: AgentPlanSnapshot = {
      plan: savedPlan({ workspaceId: "plan-workspace" }),
      steps: [],
    };

    const checkpoint = createPlanCheckpoint(succeededRun(), snapshot, "step");

    expect(checkpoint.inputs).toEqual([]);
    expect(checkpoint.configurationDigest).toBe(planContentDigest(null));
    expect(checkpoint.workspaceDigest).toBe(
      planContentDigest("plan-workspace"),
    );
    expect(checkpoint.context).toEqual({
      groupId: null,
      agentId: null,
      agentRevision: null,
      connectionId: null,
      provider: null,
      model: null,
      workspaceIds: ["plan-workspace"],
    });
  });
});

describe("createPlanCheckpoint result", () => {
  it("removes inline assets and credentials from the displayed output", () => {
    const output = "see data:image/png;base64,QUJD== and sk-abcdefghijklmnop";
    const run = succeededRun({ output });

    const { result } = createPlanCheckpoint(run, plain, "step");

    expect(result.output).toBe("see [inline asset omitted] and [redacted]");
    expect(result.isOutputReduced).toBe(true);
    expect(result.outputDigest).toBe(planContentDigest(output));
  });

  it("keeps an output that needs no reduction", () => {
    const { result } = createPlanCheckpoint(succeededRun(), plain, "step");

    expect(result.output).toBe("out");
    expect(result.isOutputReduced).toBe(false);
    expect(result.technical).toEqual({ resultCode: null, closeout: null });
    expect(result.acceptance).toBeNull();
    expect(result).not.toHaveProperty("script");
    expect(result).not.toHaveProperty("report");
  });

  it("keeps a missing output missing", () => {
    const run = succeededRun({ output: null });

    expect(createPlanCheckpoint(run, plain, "step").result.output).toBeNull();
  });
});

describe("createPlanCheckpoint result of scripts and sessions", () => {
  it("stores the stdout of a script once, in the output", () => {
    const report = {
      status: "passed",
      summary: "all fine",
      checkCount: 1,
      failedCount: 0,
      partialCount: 0,
    } as const;
    const run = succeededRun({
      output: "data:text/plain;base64,QUJD",
      script: scriptRun({ stdout: "printed", closeout: "pending" }),
      report,
    });

    const { result } = createPlanCheckpoint(run, plain, "step");

    expect(result.script).toMatchObject({ stdout: null, closeout: "pending" });
    expect(result.report).toEqual(report);
    expect(result.output).toBe("data:text/plain;base64,QUJD");
    expect(result.technical.closeout).toBe("pending");
  });

  it("sanitizes the acceptance of the session", () => {
    const run = succeededRun({
      session: sessionRecord({
        attemptId: "attempt",
        resultCode: 0,
        dispatchedPromptDigest: "prompt-digest",
        continuationCapabilities: {
          canResume: true,
          canLoad: false,
          adapter: "codex",
        },
        acceptance: {
          verdict: "accepted",
          todos: [],
          criteria: [
            {
              id: "c",
              met: true,
              evidence: "token sk-abcdefghijklmnop",
              ticketChecked: null,
            },
          ],
          decisions: ["used password: hunter2"],
          issues: [],
          summary: "key sk-abcdefghijklmnop",
          message: "sk-abcdefghijklmnop",
        },
      }),
    });

    const checkpoint = createPlanCheckpoint(run, plain, "step");

    expect(checkpoint.result.acceptance).toMatchObject({
      criteria: [{ evidence: "token [redacted]" }],
      decisions: ["used password: [redacted]"],
      summary: "key [redacted]",
      message: "[redacted]",
    });
    expect(checkpoint.result.technical).toEqual({
      resultCode: 0,
      closeout: "confirmed",
    });
    expect(checkpoint.dispatchedPromptDigest).toBe("prompt-digest");
    expect(checkpoint.session).toEqual({
      attemptId: "attempt",
      instanceId: "instance",
      sessionId: "session",
      capabilities: { canResume: true, canLoad: false, adapter: "codex" },
    });
  });

  it("leaves out the message an acceptance does not have", () => {
    const run = succeededRun({
      session: sessionRecord({
        acceptance: {
          verdict: "open",
          todos: [],
          criteria: [],
          decisions: [],
          issues: [],
          summary: "open",
        },
      }),
    });

    const { result, session } = createPlanCheckpoint(run, plain, "step");

    expect(result.acceptance).not.toHaveProperty("message");
    expect(session).toEqual({
      attemptId: null,
      instanceId: "instance",
      sessionId: "session",
      capabilities: null,
    });
  });
});
