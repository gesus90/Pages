import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { AgentPlanForcedReleaseError } from "@/backend/error/AgentPlanForcedReleaseError";
import { AgentPlanRecoveryError } from "@/backend/error/AgentPlanRecoveryError";
import { planRecoveryFailure } from "@/app/lib/agent-plan-recovery-response.server";
import { readAgentJson } from "@/app/lib/agent-json.server";
import { authenticatedUserContext } from "@/app/lib/auth.server";
import { getApplicationServices } from "@/app/lib/services.server";
import {
  agentFailureResponse,
  AGENT_NO_STORE,
} from "@/app/lib/settings-actions/settings-agents-response.server";
import { readPlanText } from "@/backend/agents/AgentPlanInput";
import { readAgentObject } from "@/backend/agents/AgentPayload";
import { AgentError } from "@/backend/error/AgentErrors";
import { logCaughtError } from "@/backend/logging/Logger";
import { planPollingResponse } from "@/app/lib/agent-plan-poll-response.server";
import { displayPlanRun } from "@/app/lib/agent-plan-display.server";

import type { Route } from "./+types/agent-plan-runs";

/** Polling reveals only the executing user's sanitized results and current status. */
export async function loader({
  request,
  context,
}: Route.LoaderArgs): Promise<Response> {
  let runId = "";
  try {
    const user = context.get(authenticatedUserContext);
    if (!user) throw new AgentError("plan_access_denied");
    const query = new URL(request.url).searchParams;
    const services = await getApplicationServices();
    if (query.has("planId")) {
      const planId = readPlanText(query.get("planId"));
      if (query.get("startRejections") === "true")
        return Response.json(
          {
            ok: true,
            planId,
            history: await services.agentPlanService.startRejections(
              user.id,
              planId,
              query.has("before") ? readPlanText(query.get("before")) : null,
            ),
          },
          { headers: AGENT_NO_STORE },
        );
      const control = await services.agentPlanService.control(user.id, planId);
      const observation = request.headers.get("X-Plan-Observation");
      if (observation === "open" || observation === "renew")
        services.runnerService.observePlan(planId, observation === "open");
      return planPollingResponse(request, {
        ok: true,
        intent: "poll-control",
        control,
      });
    }
    runId = readPlanText(query.get("runId"));
    return planPollingResponse(request, {
      ok: true,
      intent: "poll-run",
      run: displayPlanRun(await services.agentPlanService.run(user.id, runId)),
    });
  } catch (error: unknown) {
    logCaughtError("agent_plan_runs", error);

    const failure = agentFailureResponse(error, "poll-run");
    const detail: unknown = await failure.json();
    return Response.json(
      { ...readAgentObject(detail), runId },
      { status: failure.status, headers: AGENT_NO_STORE },
    );
  }
}

/** What the plan menu sends for the preview and the confirmed second step of a forced release. */
function forcedReleaseInput(
  input: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const target = {
    planId: readPlanText(input.planId),
    runId: readPlanText(input.runId),
  };
  if (input.confirmed !== true) return target;
  return {
    ...target,
    confirmed: true,
    operationId: input.operationId,
    reason: input.reason,
    previewDigest: input.previewDigest,
    ...(input.confirmUnverifiedEnd === true
      ? { confirmUnverifiedEnd: true }
      : {}),
  };
}

/**
 * Answers the preview, or deletes the reservations once an administrator confirmed it.
 * @remarks
 * The command layer checks the administrator rights, the preview binding and
 * the operation identifier; this route only carries the request.
 */
async function forcedRelease(
  userId: string,
  input: Readonly<Record<string, unknown>>,
): Promise<Response> {
  const result = await (
    await getApplicationServices()
  ).agentPlanCommands.write(
    userId,
    "plans.workspace_locks.force_release",
    forcedReleaseInput(input),
  );
  return Response.json(
    {
      ok: true,
      preview:
        "forcedReleasePreview" in result ? result.forcedReleasePreview : null,
      released: "releasedResources" in result ? result.releasedResources : null,
    },
    { headers: AGENT_NO_STORE },
  );
}

/** Names the refusal of a forced release so the dialog can say which attempt or step decided. */
function forcedReleaseFailure(error: unknown): Response | null {
  if (error instanceof AgentPlanForcedReleaseError)
    return Response.json(
      { ok: false, error: "forced_release_refused", refusal: error.refusal },
      {
        status: error.refusal.code === "preview_changed" ? 409 : 400,
        headers: AGENT_NO_STORE,
      },
    );
  if (error instanceof AgentOperationError && error.code === "FORBIDDEN")
    return Response.json(
      { ok: false, error: "forbidden" },
      { status: 403, headers: AGENT_NO_STORE },
    );
  if (error instanceof AgentOperationError && error.code === "CONFLICT")
    return Response.json(
      { ok: false, error: "conflict" },
      { status: 409, headers: AGENT_NO_STORE },
    );
  return null;
}

function actionFailure(error: unknown): Response {
  const forced = forcedReleaseFailure(error);
  if (forced) return forced;
  if (error instanceof AgentPlanRecoveryError)
    return planRecoveryFailure(error);
  return agentFailureResponse(error, "cleanup-decision");
}

/** Accepts the owner's explicit retry or process-end attestation; never starts a run. */
export async function action({
  request,
  context,
}: Route.ActionArgs): Promise<Response> {
  try {
    if (request.method !== "POST")
      return new Response(null, {
        status: 405,
        headers: { ...AGENT_NO_STORE, Allow: "POST" },
      });
    const user = context.get(authenticatedUserContext);
    const origin = request.headers.get("Origin");
    if (!user || (origin !== null && origin !== new URL(request.url).origin))
      throw new AgentError("plan_access_denied");
    const input = readAgentObject(await readAgentJson(request));
    if (input.action === "release_workspace_locks") {
      if (input.confirm !== true) throw new AgentError("plan_run_unavailable");
      await (
        await getApplicationServices()
      ).agentPlanService.releaseWorkspaceLocks(
        user.id,
        readPlanText(input.runId),
      );
      return Response.json({ ok: true }, { headers: AGENT_NO_STORE });
    }
    if (input.action === "force_release_workspace_locks")
      return await forcedRelease(user.id, input);
    if (input.action !== "retry" && input.action !== "release")
      throw new AgentError("plan_run_unavailable");
    if (input.action === "release" && input.processEndVerified !== true)
      throw new AgentError("plan_run_unavailable");
    await (
      await getApplicationServices()
    ).agentPlanService.decideWorkspaceCleanup(user.id, {
      planId: readPlanText(input.planId),
      runId: readPlanText(input.runId),
      workspaceId: readPlanText(input.workspaceId),
      action: input.action,
    });
    return Response.json({ ok: true }, { headers: AGENT_NO_STORE });
  } catch (error: unknown) {
    logCaughtError("agent_workspace_cleanup_decision", error);
    return actionFailure(error);
  }
}
