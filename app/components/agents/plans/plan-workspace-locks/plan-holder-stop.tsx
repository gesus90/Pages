import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/app/components/ui/button";
import { createRandomUuid } from "@/app/lib/random-uuid";

import { recoveryErrorText } from "../plan-recovery-panel";

import type { AgentPlanWorkspaceLock } from "@/definition/AgentPlanWorkspaceLock";

/** The blockers of a forced release that only the end of the holder's job lifts. */
const RUNNING_HOLDER_BLOCKERS: ReadonlySet<string> = new Set([
  "process_alive",
  "scope_alive",
  "job_not_ended",
]);

type HolderStopState =
  | { readonly phase: "idle" | "pending" | "requested" }
  | { readonly phase: "failed"; readonly code: string };

/**
 * Whether the regular release refused because a process of the holder may still write.
 * @param code - The code the regular release was refused with.
 * @returns Whether the reservation itself offers the holder's Stop next to the refusal.
 */
export function isHolderStopRefusal(code: string): boolean {
  return code === "cleanup_unconfirmed";
}

/**
 * Whether a blocker of the forced release names a job of the holder that still runs.
 * @param code - The blocker the preview of the forced release named.
 * @returns Whether stopping the holding run can lift it.
 */
export function isRunningHolderBlocker(code: string): boolean {
  return RUNNING_HOLDER_BLOCKERS.has(code);
}

function readStopFailure(payload: unknown): string {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    typeof payload.error === "string"
  )
    return payload.error;
  return "general";
}

/** Sends the Stop of exactly this run; `null` when the server accepted it. */
async function requestHolderStop(
  target: Pick<AgentPlanWorkspaceLock, "planId" | "runId">,
): Promise<string | null> {
  const body = new FormData();
  body.set("intent", "stop-plan");
  // Every click is its own command: a second Stop ends a stopping run by force.
  body.set("requestKey", createRandomUuid());
  body.set("planId", target.planId);
  body.set("runId", target.runId);
  const response = await fetch("/agents/plans", {
    method: "POST",
    body,
    cache: "no-store",
  });
  const payload: unknown = await response.json();
  const isAccepted =
    response.ok &&
    typeof payload === "object" &&
    payload !== null &&
    "ok" in payload &&
    payload.ok === true;
  return isAccepted ? null : readStopFailure(payload);
}

/**
 * Stops the run that holds the workspace, not the newest run of the open plan.
 * @remarks
 * The Stop of the plan controls only its newest run. When that run waits for
 * the workspace of an older run whose job still runs, this Stop reaches the
 * older run; the waiting run stays as it is.
 */
export function PlanHolderStop({
  entry,
}: {
  readonly entry: Pick<AgentPlanWorkspaceLock, "planId" | "runId" | "canStop">;
}): React.ReactElement | null {
  const { t } = useTranslation();
  const [state, setState] = useState<HolderStopState>({ phase: "idle" });
  if (!entry.canStop) return null;
  async function stop(): Promise<void> {
    if (state.phase === "pending") return;
    if (
      !window.confirm(
        t("plans.workspaceLocks.stopConfirm", { run: entry.runId }),
      )
    )
      return;
    setState({ phase: "pending" });
    try {
      const failure = await requestHolderStop(entry);
      setState(
        failure === null
          ? { phase: "requested" }
          : { phase: "failed", code: failure },
      );
    } catch {
      setState({ phase: "failed", code: "general" });
    }
  }
  return (
    <div className="mt-2 flex flex-col items-start gap-1">
      <p>{t("plans.workspaceLocks.stopHint")}</p>
      <Button
        size="sm"
        variant="outline"
        isPending={state.phase === "pending"}
        onClick={() => void stop()}
      >
        {t("plans.workspaceLocks.stop")}
      </Button>
      {state.phase === "requested" ? (
        <p role="status">
          {t("plans.workspaceLocks.stopRequested", { run: entry.runId })}
        </p>
      ) : null}
      {state.phase === "failed" ? (
        <p role="alert" className="text-destructive">
          {recoveryErrorText(t, state.code)}
        </p>
      ) : null}
    </div>
  );
}
