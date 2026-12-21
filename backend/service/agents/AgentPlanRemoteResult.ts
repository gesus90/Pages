import { AGENT_ACCESS_POLICY_VERSION } from "@/definition/AgentAccessMode";
import { agentRunOptionsFor } from "@/definition/AgentConfiguration";
import { RUNNER_TOOL_PROVIDERS } from "@/definition/RunnerExecution";
import { readAgentObject } from "@/backend/agents/AgentPayload";
import { readPlanNode } from "@/backend/agents/AgentPlanInput";
import { readPlanContract } from "@/backend/agents/AgentPlanSessionInput";
import { planContentDigest } from "@/backend/agents/AgentPlanContentDigest";
import type { RemotePlanStep } from "./AgentPlanRemoteExecution";
import type {
  AgentPlanNode,
  AgentPlanStepResult,
} from "@/definition/AgentPlan";
import type { AgentPlanSessionRecord } from "@/definition/AgentPlanSession";
import type { RunnerExecution } from "@/definition/RunnerExecution";

/** Builds CLI diagnostics in the event transaction, before immutable completion is checkpointed. */
export function recordRemoteAgentResult(
  snapshot: unknown,
  command: RunnerExecution | undefined,
  result: AgentPlanStepResult,
): AgentPlanStepResult {
  const program = command?.program;
  if (command === undefined || program?.kind !== "cli") return result;
  const target = result.execution?.target;
  if (target?.kind !== "remote")
    throw new Error("Remote CLI execution missing");
  const basis = readAgentObject(snapshot);
  const entries: readonly unknown[] = Array.isArray(basis.remoteSteps)
    ? basis.remoteSteps
    : [];
  const pinned = entries.find(
    (entry) => readAgentObject(readAgentObject(entry).step).id === result.id,
  );
  const step = readPlanNode(readAgentObject(pinned).step);
  if (step.type !== "agent") throw new Error("Remote CLI node missing");
  const acceptanceContract = pinnedContract(pinned);
  return remoteAgentResult(
    { step, target, command, program, acceptanceContract },
    result,
  );
}

/** Invalid or legacy snapshots remain diagnosable, but cannot prove acceptance. */
function pinnedContract(pinned: unknown): ReturnType<typeof readPlanContract> {
  try {
    return readPlanContract(readAgentObject(pinned).acceptanceContract);
  } catch {
    return null;
  }
}

type RemoteProgress = NonNullable<AgentPlanStepResult["remote"]>;

function remoteSessionId(progress: RemoteProgress): string | null {
  return (
    progress.terminal?.sessionId ??
    progress.continuation?.sessionId ??
    (progress.outputJournalVersion === 2 ? null : progress.sessionId)
  );
}

function remoteExit(progress: RemoteProgress): {
  readonly code: number | null;
  readonly signal: string | null;
} {
  return { code: progress.exitCode ?? null, signal: progress.signal ?? null };
}

/** Stores the ordinary diagnostic report for a one-shot remote CLI session. */
function remoteAgentResult(
  remote: Pick<RemotePlanStep, "target" | "command"> & {
    readonly step: Extract<AgentPlanNode, { type: "agent" }>;
    readonly program: Extract<RunnerExecution["program"], { kind: "cli" }>;
    readonly acceptanceContract: ReturnType<typeof readPlanContract>;
  },
  result: AgentPlanStepResult,
): AgentPlanStepResult {
  const progress = result.remote;
  if (!progress) return result;
  const node = remote.step;
  const program = remote.program;
  if (!program.route.tool) return result;
  const runner = RUNNER_TOOL_PROVIDERS[program.route.tool];
  const options = agentRunOptionsFor(runner, node.configuration?.template.run);
  const contract = remote.acceptanceContract;
  const acceptance = null;
  return {
    ...result,
    session: {
      // Runner events replace the session while a new job still belongs to the same retry sequence.
      ...(result.session?.retry?.state === "running"
        ? { retry: result.session.retry }
        : {}),
      runner,
      mode: "one_shot",
      instanceId: progress.jobId,
      attemptId: result.execution?.attemptId,
      dispatchedPromptDigest: planContentDigest(program.prompt),
      sessionId: remoteSessionId(progress),
      ...remoteContinuation(progress.continuation, runner),
      processId: null,
      startedAt: progress.startedAt,
      turnEndedAt: progress.endedAt,
      endedAt: progress.endedAt,
      exit: remoteExit(progress),
      closeout: progress.closeout,
      leftoverProcesses: null,
      resultCode: remoteResultCode(result),
      requested: {
        runner,
        connectionId: remote.target.connectionId,
        connectionName: remote.target.connectionName,
        model: program.model,
        reasoningEffort: program.reasoningEffort,
        options,
        unattended: program.access,
        mcp: remote.command.pagesAccess === 1,
        directory: remote.target.path,
      },
      // The runner protocol carries only the two modes; the policy belongs to the session's identity.
      effective: {
        accessPolicy: `${options.access === "read_only" ? "read_only" : "yolo"} v${AGENT_ACCESS_POLICY_VERSION}`,
      },
      definition: null,
      contract,
      acceptance,
      events: [],
    },
  };
}

/**
 * The continuation evidence of a runner that kept the session of a writing job.
 * @remarks
 * The capability follows the runner's own statement and never the tool's
 * name; a runner without continuation support reports nothing, so the record
 * has neither capabilities nor effects and the retry decision names the gap.
 */
function remoteContinuation(
  evidence: NonNullable<AgentPlanStepResult["remote"]>["continuation"],
  runner: string,
): Pick<AgentPlanSessionRecord, "continuationCapabilities" | "effects"> {
  if (!evidence) return {};
  return {
    continuationCapabilities: {
      canResume: evidence.canResume,
      canLoad: false,
      adapter: `Pages runner ${runner}`,
    },
    effects: { tools: evidence.tools, calls: evidence.calls },
  };
}

function remoteResultCode(result: AgentPlanStepResult): 0 | -1 | null {
  if (result.status === "succeeded") return 0;
  return result.status === "failed" || result.status === "cancelled"
    ? -1
    : null;
}
