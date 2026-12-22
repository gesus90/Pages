import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { useRegionFormatter } from "@/app/components/common/region-provider";
import { Button } from "@/app/components/ui/button";
import { Checkbox } from "@/app/components/ui/checkbox";
import { Textarea } from "@/app/components/ui/textarea";
import { readForcedReleaseReply } from "@/app/lib/agent-plan-forced-release-input";
import { FORCED_RELEASE_REASON_MAX_LENGTH } from "@/definition/AgentPlanForcedRelease";

import {
  PlanHolderStop,
  isHolderStopRefusal,
  isRunningHolderBlocker,
} from "./plan-holder-stop";

import type { TFunction } from "i18next";
import type { ForcedReleaseReply } from "@/app/lib/agent-plan-forced-release-input";
import type {
  ForcedReleasePreview,
  ForcedReleaseRefusal,
  ForcedReleaseRunnerFact,
  ForcedReleaseStoredState,
} from "@/definition/AgentPlanForcedRelease";
import type { AgentPlanWorkspaceLock } from "@/definition/AgentPlanWorkspaceLock";

/** The refusals of the regular release that the forced release of an administrator can follow. */
const FORCEABLE_REFUSALS: ReadonlySet<string> = new Set([
  "cleanup_unconfirmed",
  "action_unavailable",
]);

interface ForcedReleaseFailure {
  readonly code: string;
  /** The limit or fact the server named, when it did. */
  readonly refusal: ForcedReleaseRefusal | null;
}

type ForcedReleaseState =
  | { readonly phase: "loading" }
  | { readonly phase: "failed"; readonly failure: ForcedReleaseFailure }
  | {
      readonly phase: "ready";
      readonly preview: ForcedReleasePreview;
      readonly hasChanged: boolean;
    };

async function postForcedRelease(
  body: Readonly<Record<string, unknown>>,
): Promise<ForcedReleaseReply> {
  const response = await fetch("/agent-api/plan-runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "force_release_workspace_locks", ...body }),
  });
  return readForcedReleaseReply(await response.json());
}

async function loadForcedRelease(
  target: Pick<AgentPlanWorkspaceLock, "planId" | "runId">,
  hasChanged: boolean,
): Promise<ForcedReleaseState> {
  try {
    const reply = await postForcedRelease(target);
    if (reply.ok && reply.preview)
      return { phase: "ready", preview: reply.preview, hasChanged };
    const failure = reply.ok
      ? { code: "general", refusal: null }
      : { code: reply.code, refusal: reply.refusal };
    return { phase: "failed", failure };
  } catch {
    return { phase: "failed", failure: { code: "general", refusal: null } };
  }
}

/** Names the limit with the step and attempt it concerns, in the words of the person. */
function refusalText(t: TFunction, refusal: ForcedReleaseRefusal): string {
  const parts = [t(`plans.workspaceLocks.forced.refusal.${refusal.code}`)];
  if (refusal.stepId !== undefined)
    parts.push(
      t("plans.workspaceLocks.forced.refusalStep", { step: refusal.stepId }),
    );
  if (refusal.attemptId !== undefined)
    parts.push(
      t("plans.workspaceLocks.forced.refusalAttempt", {
        attempt: refusal.attemptId,
      }),
    );
  if (refusal.detail !== undefined)
    parts.push(
      t("plans.workspaceLocks.forced.refusalDetail", {
        detail: refusalDetail(t, refusal),
      }),
    );
  return parts.join(" ");
}

function refusalDetail(t: TFunction, refusal: ForcedReleaseRefusal): string {
  const detail = refusal.detail ?? "";
  if (refusal.code === "job_not_ended")
    return t(`plans.workspaceLocks.forced.jobStatus.${detail}`, {
      defaultValue: detail,
    });
  if (refusal.code === "closeout_unconfirmed")
    return t(`plans.workspaceLocks.forced.closeout.${detail}`, {
      defaultValue: detail,
    });
  return detail;
}

function failureText(t: TFunction, failure: ForcedReleaseFailure): string {
  if (failure.refusal) return refusalText(t, failure.refusal);
  return t([
    `plans.workspaceLocks.forced.error.${failure.code}`,
    "plans.workspaceLocks.forced.error.general",
  ]);
}

/**
 * What follows a refused regular release.
 * @remarks
 * Everybody reads that only administrators can force the release;
 * an administrator gets the facts of the run and its runner and the second step.
 */
export function PlanForcedReleaseEntry({
  entry,
  failureCode,
  onReleased,
}: {
  readonly entry: AgentPlanWorkspaceLock;
  /** The code the regular release was refused with. */
  readonly failureCode: string;
  readonly onReleased: () => void;
}): React.ReactElement | null {
  const { t } = useTranslation();
  if (!FORCEABLE_REFUSALS.has(failureCode)) return null;
  if (!entry.canForceRelease)
    return <p className="mt-1">{t("plans.workspaceLocks.forced.adminOnly")}</p>;
  // After this refusal the reservation itself already offers the holder's Stop.
  const isHolderStopOffered = !isHolderStopRefusal(failureCode);
  return (
    <ForcedReleasePanel
      entry={entry}
      isHolderStopOffered={isHolderStopOffered}
      onReleased={onReleased}
    />
  );
}

function ForcedReleasePanel({
  entry,
  isHolderStopOffered,
  onReleased,
}: {
  readonly entry: AgentPlanWorkspaceLock;
  /** Whether the panel offers the holder's Stop while a job of the holder still runs. */
  readonly isHolderStopOffered: boolean;
  readonly onReleased: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const { planId, runId } = entry;
  const [state, setState] = useState<ForcedReleaseState>({ phase: "loading" });
  useEffect(() => {
    let isCurrent = true;
    void loadForcedRelease({ planId, runId }, false).then((next) => {
      if (isCurrent) setState(next);
    });
    return () => {
      isCurrent = false;
    };
  }, [planId, runId]);
  function reload(hasChanged: boolean): void {
    setState({ phase: "loading" });
    void loadForcedRelease({ planId, runId }, hasChanged).then(setState);
  }
  return (
    <section
      aria-label={t("plans.workspaceLocks.forced.title")}
      className="mt-3 flex flex-col gap-3 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-foreground"
    >
      <h3 className="text-sm font-semibold text-destructive">
        {t("plans.workspaceLocks.forced.title")}
      </h3>
      {state.phase === "loading" ? (
        <p role="status">{t("plans.workspaceLocks.forced.loading")}</p>
      ) : null}
      {state.phase === "failed" ? (
        <>
          <p role="alert" className="text-destructive">
            {failureText(t, state.failure)}
          </p>
          <Button size="sm" variant="outline" onClick={() => reload(false)}>
            {t("plans.workspaceLocks.forced.reload")}
          </Button>
        </>
      ) : null}
      {state.phase === "ready" ? (
        <ForcedReleaseReady
          preview={state.preview}
          hasChanged={state.hasChanged}
          stopEntry={isHolderStopOffered ? entry : null}
          onReleased={onReleased}
          onChanged={() => reload(true)}
          onReload={() => reload(false)}
        />
      ) : null}
    </section>
  );
}

function ForcedReleaseReady({
  preview,
  hasChanged,
  stopEntry,
  onReleased,
  onChanged,
  onReload,
}: {
  readonly preview: ForcedReleasePreview;
  readonly hasChanged: boolean;
  /** The reservation whose holder this panel may offer to stop; `null` when it offers no Stop. */
  readonly stopEntry: AgentPlanWorkspaceLock | null;
  readonly onReleased: () => void;
  readonly onChanged: () => void;
  readonly onReload: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <>
      {hasChanged ? (
        <p role="alert" className="text-warning">
          {t("plans.workspaceLocks.forced.changed")}
        </p>
      ) : null}
      <p>{t("plans.workspaceLocks.forced.intro")}</p>
      <ForcedReleaseFacts preview={preview} />
      <ForcedReleaseTable preview={preview} />
      {preview.blockers.length > 0 ? (
        <ForcedReleaseBlocked
          blockers={preview.blockers}
          stopEntry={stopEntry}
          onReload={onReload}
        />
      ) : (
        <ForcedReleaseForm
          key={preview.previewDigest}
          preview={preview}
          onReleased={onReleased}
          onChanged={onChanged}
        />
      )}
    </>
  );
}

function ForcedReleaseFacts({
  preview,
}: {
  readonly preview: ForcedReleasePreview;
}): React.ReactElement {
  const { t } = useTranslation();
  const { formatDateTime } = useRegionFormatter();
  return (
    <div className="flex flex-col gap-1">
      <p>{t("plans.workspaceLocks.forced.plan", { plan: preview.planName })}</p>
      <p>
        {t("plans.workspaceLocks.forced.run", {
          run: preview.runId,
          status: t(`plans.status.${preview.status}`),
          since: formatDateTime(preview.acquiredAt),
          hours: Math.floor(preview.ageMilliseconds / 3_600_000),
          minutes: Math.floor(preview.ageMilliseconds / 60_000) % 60,
        })}
      </p>
      <p className="font-medium">
        {t("plans.workspaceLocks.forced.resources")}
      </p>
      <ul className="list-disc pl-5">
        {preview.resources.map((resource) => (
          <li key={resource} className="font-mono">
            {resource}
          </li>
        ))}
      </ul>
      <p className="font-medium">
        {t("plans.workspaceLocks.forced.regularRefusal")}
      </p>
      <p>
        {preview.regularRefusal
          ? refusalText(t, preview.regularRefusal)
          : t("plans.workspaceLocks.forced.noRegularRefusal")}
      </p>
    </div>
  );
}

interface ForcedReleaseRow {
  readonly key: string;
  readonly stored: ForcedReleaseStoredState | null;
  readonly fact: ForcedReleaseRunnerFact | null;
}

/** Pairs each stored attempt with what its runner reports now; a fact without a stored entry stays visible. */
function forcedReleaseRows(
  preview: ForcedReleasePreview,
): readonly ForcedReleaseRow[] {
  const rows = preview.storedCloseouts.map((stored) => ({
    key: `${stored.kind}:${stored.stepId}:${stored.attemptId ?? ""}`,
    stored,
    fact:
      preview.runnerFacts.find(
        (candidate) =>
          stored.attemptId !== null && candidate.attemptId === stored.attemptId,
      ) ?? null,
  }));
  const paired = new Set(rows.map((row) => row.fact?.attemptId));
  const unpaired = preview.runnerFacts
    .filter((fact) => !paired.has(fact.attemptId))
    .map((fact) => ({ key: `fact:${fact.attemptId}`, stored: null, fact }));
  return [...rows, ...unpaired];
}

function ForcedReleaseTable({
  preview,
}: {
  readonly preview: ForcedReleasePreview;
}): React.ReactElement | null {
  const { t } = useTranslation();
  const rows = forcedReleaseRows(preview);
  if (rows.length === 0) return null;
  return (
    <table className="w-full text-left align-top">
      <caption className="pb-1 text-left font-medium">
        {t("plans.workspaceLocks.forced.storedAndRunner")}
      </caption>
      <thead>
        <tr>
          <th scope="col" className="pr-2 font-medium">
            {t("plans.workspaceLocks.forced.table.attempt")}
          </th>
          <th scope="col" className="pr-2 font-medium">
            {t("plans.workspaceLocks.forced.table.stored")}
          </th>
          <th scope="col" className="font-medium">
            {t("plans.workspaceLocks.forced.table.runner")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="border-t border-destructive/20">
            <th scope="row" className="py-1 pr-2 font-normal wrap-anywhere">
              {row.stored
                ? `${t(`plans.workspaceLocks.forced.kind.${row.stored.kind}`)} ${row.stored.stepId}`
                : (row.fact?.stepId ?? "")}
            </th>
            <td className="py-1 pr-2">
              {row.stored
                ? t(
                    `plans.workspaceLocks.forced.closeout.${row.stored.closeout}`,
                  )
                : "–"}
            </td>
            <td className="py-1">
              <ForcedReleaseRunnerCell fact={row.fact} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ForcedReleaseRunnerCell({
  fact,
}: {
  readonly fact: ForcedReleaseRunnerFact | null;
}): React.ReactElement {
  const { t } = useTranslation();
  if (!fact) return <>–</>;
  const host = (state: ForcedReleaseRunnerFact["process"]): string =>
    t(`plans.workspaceLocks.forced.host.${state}`);
  return (
    <>
      {fact.isReachable ? (
        <>
          <p>
            {t("plans.workspaceLocks.forced.runnerFact.status", {
              status: t(
                `plans.workspaceLocks.forced.jobStatus.${fact.jobStatus ?? "unknown"}`,
              ),
            })}
          </p>
          <p>
            {t("plans.workspaceLocks.forced.runnerFact.closeout", {
              closeout: t(
                `plans.workspaceLocks.forced.runnerCloseout.${fact.runnerCloseout ?? "none"}`,
              ),
            })}
          </p>
          {fact.isStatusClear ? null : (
            <p className="text-warning">
              {t("plans.workspaceLocks.forced.runnerFact.unclear")}
            </p>
          )}
        </>
      ) : (
        <p className="font-medium text-warning">
          {t("plans.workspaceLocks.forced.runnerFact.unreachable")}
        </p>
      )}
      <p>
        {t("plans.workspaceLocks.forced.runnerFact.process", {
          state: host(fact.process),
        })}
      </p>
      <p>
        {t("plans.workspaceLocks.forced.runnerFact.scope", {
          state: host(fact.scope),
        })}
      </p>
    </>
  );
}

function ForcedReleaseBlockers({
  blockers,
}: {
  readonly blockers: readonly ForcedReleaseRefusal[];
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div role="alert" className="flex flex-col gap-1 text-destructive">
      <p className="font-medium">
        {t("plans.workspaceLocks.forced.blockers.heading")}
      </p>
      <ul className="list-disc pl-5">
        {blockers.map((blocker, index) => (
          <li key={`${blocker.code}:${String(index)}`}>
            {refusalText(t, blocker)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The limits of a blocked release, the Stop of a holder whose job still runs, and a fresh read after it. */
function ForcedReleaseBlocked({
  blockers,
  stopEntry,
  onReload,
}: {
  readonly blockers: readonly ForcedReleaseRefusal[];
  readonly stopEntry: AgentPlanWorkspaceLock | null;
  readonly onReload: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const isHolderRunning = blockers.some((blocker) =>
    isRunningHolderBlocker(blocker.code),
  );
  return (
    <>
      <ForcedReleaseBlockers blockers={blockers} />
      {stopEntry && isHolderRunning ? (
        <PlanHolderStop entry={stopEntry} />
      ) : null}
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        onClick={onReload}
      >
        {t("plans.workspaceLocks.forced.reload")}
      </Button>
    </>
  );
}

/** The extra confirmation a release needs while the end of the processes could not be verified. */
function UnverifiedEndConfirmation({
  isChecked,
  onChange,
}: {
  readonly isChecked: boolean;
  readonly onChange: (isChecked: boolean) => void;
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <>
      <p role="alert" className="font-medium text-warning">
        {t("plans.workspaceLocks.forced.unverified.warning")}
      </p>
      <label className="flex items-start gap-2">
        <Checkbox
          checked={isChecked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{t("plans.workspaceLocks.forced.unverified.confirm")}</span>
      </label>
    </>
  );
}

function ForcedReleaseForm({
  preview,
  onReleased,
  onChanged,
}: {
  readonly preview: ForcedReleasePreview;
  readonly onReleased: () => void;
  readonly onChanged: () => void;
}): React.ReactElement {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  const [isUnverifiedConfirmed, setUnverifiedConfirmed] = useState(false);
  const [isPending, setPending] = useState(false);
  const [error, setError] = useState<ForcedReleaseFailure | null>(null);
  // One identifier per preview: a repeated send after a lost answer replays the first outcome.
  const [operationId] = useState(() => crypto.randomUUID());
  const needsConfirmation = preview.requiresUnverifiedConfirmation;
  const isReady =
    reason.trim() !== "" && (!needsConfirmation || isUnverifiedConfirmed);
  async function submit(): Promise<void> {
    if (isPending || !isReady) return;
    if (!window.confirm(t("plans.workspaceLocks.forced.submitConfirm"))) return;
    setPending(true);
    setError(null);
    try {
      const reply = await postForcedRelease({
        planId: preview.planId,
        runId: preview.runId,
        confirmed: true,
        operationId,
        reason: reason.trim(),
        previewDigest: preview.previewDigest,
        ...(needsConfirmation ? { confirmUnverifiedEnd: true } : {}),
      });
      if (reply.ok) onReleased();
      else if (reply.refusal?.code === "preview_changed") onChanged();
      else setError({ code: reply.code, refusal: reply.refusal });
    } catch {
      setError({ code: "general", refusal: null });
    } finally {
      setPending(false);
    }
  }
  return (
    <form
      className="flex flex-col gap-2 border-t border-destructive/20 pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {needsConfirmation ? (
        <UnverifiedEndConfirmation
          isChecked={isUnverifiedConfirmed}
          onChange={setUnverifiedConfirmed}
        />
      ) : null}
      <label className="flex flex-col gap-1">
        <span className="font-medium">
          {t("plans.workspaceLocks.forced.reasonLabel")}
        </span>
        <Textarea
          value={reason}
          maxLength={FORCED_RELEASE_REASON_MAX_LENGTH}
          required
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <p className="text-muted-foreground">
        {t("plans.workspaceLocks.forced.reasonHint")}
      </p>
      <Button
        type="submit"
        size="sm"
        variant="destructive"
        className="self-start"
        disabled={!isReady}
        isPending={isPending}
      >
        {t("plans.workspaceLocks.forced.submit")}
      </Button>
      {error ? (
        <p role="alert" className="text-destructive">
          {failureText(t, error)}
        </p>
      ) : null}
    </form>
  );
}
