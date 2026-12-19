import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/*
 * Branding note: the ChatGPT app icon names the vendor of the subscription
 * beside its written name; the file is kept unchanged in `assets/providers/`
 * and only scaled here.
 */
import chatgptUrl from "@/assets/providers/logo-chatgpt.png?no-inline";

import { Button } from "@/app/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/app/components/ui/dialog";
import { cn } from "@/app/lib/cn";
import { createRandomUuid } from "@/app/lib/random-uuid";
import { codexWindowLength } from "@/definition/CodexQuota";

import { QuotaHeaderBadges } from "./quota-card-frame";
import {
  QUOTA_CARD_CLASS,
  QUOTA_WINDOWS_AREA_CLASS,
} from "./quota-card-layout";
import { codexCardView } from "./quota-card-state";
import { QuotaNotice } from "./quota-notice";
import {
  QuotaBadgePlaceholder,
  QuotaWindowsPlaceholder,
} from "./quota-placeholders";
import { QuotaStatusLine } from "./quota-status-line";
import {
  formatQuotaExpiryDate,
  useQuotaDeadline,
  useQuotaWindowExpiry,
} from "./quota-time";
import { QuotaWindow } from "./quota-window";

import type { TFunction } from "i18next";
import type {
  CodexPlan,
  CodexQuotaAccount,
  CodexQuotaWindow as ReportedWindow,
} from "@/definition/CodexQuota";
import type { CodexResetCredits } from "@/definition/CodexResetCredit";
import type { CodexCardBody } from "./quota-card-state";
import type {
  CodexResetRedeemResult,
  RedeemCodexResetCredit,
} from "./quota-requests";

/**
 * The window area of a Codex card: the windows, or the notice in their place.
 * @remarks
 * It is the area of the Claude card: it takes the height between head and
 * status line, and one window or a notice stands centred in it, so nothing
 * greyed holds the place of a missing window. `primary` stands before
 * `secondary`.
 */
function CodexCardWindows({
  body,
  targetAt,
  hasPlan,
}: {
  readonly body: CodexCardBody;
  readonly targetAt: number;
  readonly hasPlan: boolean;
}): React.ReactElement {
  return (
    <div
      data-quota-windows={
        body.kind === "windows" ? body.windows.length : "notice"
      }
      className={QUOTA_WINDOWS_AREA_CLASS}
    >
      {body.kind === "windows" ? (
        body.windows.map((quotaWindow) => (
          <CodexQuotaWindow
            key={quotaWindow.kind}
            quotaWindow={quotaWindow}
            targetAt={targetAt}
            isStale={body.isStale}
          />
        ))
      ) : (
        <QuotaNotice
          notice={body.notice}
          provider="codex_cli"
          hasPlan={hasPlan}
        />
      )}
    </div>
  );
}

/**
 * The card of one Codex connection: its name, the ChatGPT subscription, the
 * windows of the general Codex quota and what happened at the last query.
 * @remarks
 * It has the form of the Claude card: the 44 px head with a 32 px ChatGPT
 * logo, the connection name, "ChatGPT-Abo" and the plan badge, the window
 * area and the 48 px status line, in a card of the same size. A current
 * card shows only reported windows with a remaining or unknown reset. A
 * card without stored figures shows placeholders and "Wird
 * geladen …" until its query answers; a card with stored figures keeps them
 * in full colour while the query runs or fails and names the time of the
 * last answer. A card whose account has reset credits names their number and
 * expiry above the status line; an administrator can redeem one there after
 * an explicit confirmation, and a card without credits shows nothing of it.
 */
export function CodexQuotaCard({
  account,
  isRetrying,
  targetAt,
  onRetry,
  onRedeemResetCredit,
}: {
  readonly account: CodexQuotaAccount;
  readonly isRetrying: boolean;
  readonly targetAt: number;
  readonly onRetry: () => void;
  readonly onRedeemResetCredit: RedeemCodexResetCredit;
}): React.ReactElement {
  const { t } = useTranslation();
  const now = new Date();
  const view = codexCardView(account, now);
  useQuotaWindowExpiry(
    view.body.kind === "windows" && !view.body.isStale ? view.body.windows : [],
    now,
  );
  useQuotaDeadline(
    view.resetCredits?.expiresAt
      ? Date.parse(view.resetCredits.expiresAt)
      : Infinity,
  );
  const attempt = useResetAttempt(account.connectionId, onRedeemResetCredit);
  const isLoading = view.status.kind === "stored" && view.status.at === null;

  return (
    <article
      data-quota-card={account.connectionId}
      data-quota-provider="codex_cli"
      data-quota-loading={isLoading ? "true" : "false"}
      aria-busy={isLoading || isRetrying}
      className={QUOTA_CARD_CLASS}
    >
      <header className="flex h-11 shrink-0 items-center gap-3">
        <img
          src={chatgptUrl}
          alt=""
          draggable={false}
          className="size-8 shrink-0 rounded-[9px]"
        />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-bold text-foreground">
            {account.name}
          </h3>
          <p className="truncate text-xs text-muted-foreground">
            {t("agentsPage.card.codex")}
          </p>
        </div>
        <QuotaHeaderBadges location={account.executionLocation ?? null}>
          {isLoading ? (
            <QuotaBadgePlaceholder isWide />
          ) : (
            <CodexPlanBadge plan={account.plan} />
          )}
        </QuotaHeaderBadges>
      </header>
      {isLoading ? (
        <QuotaWindowsPlaceholder />
      ) : (
        <CodexCardWindows
          body={view.body}
          targetAt={targetAt}
          hasPlan={account.plan !== null}
        />
      )}
      {view.resetCredits && !isLoading ? (
        <CodexResetCreditRow
          credits={view.resetCredits}
          onOpen={attempt.open}
        />
      ) : null}
      <CodexResetCreditDialog name={account.name} attempt={attempt} />
      <QuotaStatusLine
        status={view.status}
        source={{ provider: "codex_cli", generalLimit: view.limit }}
        isRetrying={isRetrying}
        onRetry={onRetry}
      />
    </article>
  );
}

function codexWindowLabel(
  durationMinutes: number | null,
  t: TFunction,
): string {
  const length = codexWindowLength(durationMinutes);
  switch (length.kind) {
    case "five_hour":
    case "seven_day":
      return t(`agentsPage.window.${length.kind}`);
    case "unknown":
      return t("agentsPage.codex.window.unknown");
    case "days":
    case "hours":
    case "minutes":
      return t(`agentsPage.codex.window.${length.kind}`, {
        count: length.count,
      });
  }
}

function CodexQuotaWindow({
  quotaWindow,
  targetAt,
  isStale = false,
}: {
  readonly quotaWindow: ReportedWindow;
  readonly targetAt: number;
  readonly isStale?: boolean;
}): React.ReactElement {
  const { t } = useTranslation();
  return (
    <QuotaWindow
      figures={{
        kind: quotaWindow.kind,
        label: codexWindowLabel(quotaWindow.durationMinutes, t),
        usedPercentage: quotaWindow.usedPercent,
        resetsAt: quotaWindow.resetsAt,
        durationMinutes: quotaWindow.durationMinutes,
        pace: quotaWindow.pace,
      }}
      targetAt={targetAt}
      isStale={isStale}
    />
  );
}

function CodexPlanBadge({
  plan,
}: {
  readonly plan: CodexPlan | null;
}): React.ReactElement {
  const { t } = useTranslation();
  const isKnown = plan !== null;
  return (
    <span
      data-codex-plan={plan ?? "unknown"}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-[7px] border bg-surface py-[2px] pr-2 pl-[2px] text-[11px] leading-none font-semibold",
        isKnown
          ? "w-[88px] border-chatgpt text-foreground"
          : "border-border text-muted-foreground",
      )}
    >
      {isKnown ? (
        <img
          src={chatgptUrl}
          alt=""
          draggable={false}
          className="size-[18px] shrink-0 rounded-[5px]"
        />
      ) : (
        <span
          aria-hidden="true"
          className="size-[18px] shrink-0 rounded-[5px] bg-muted"
        />
      )}
      <span className="whitespace-nowrap">
        {plan === null
          ? t("agentsPage.plan.unknown")
          : t(`agentsPage.codex.plan.${plan}`)}
      </span>
    </span>
  );
}

/** What the confirmation of a reset credit redemption does and shows. */
interface ResetAttempt {
  readonly isOpen: boolean;
  readonly isRunning: boolean;
  /** What the last call ended with; `null` before the call. */
  readonly result: CodexResetRedeemResult | null;
  readonly open: () => void;
  readonly handleOpenChange: (isOpen: boolean) => void;
  readonly confirm: () => void;
}

/**
 * Holds the attempt to redeem a reset credit of one card.
 * @remarks
 * The identifier of the attempt is made when the dialog opens and kept until
 * Codex gave a definite outcome, so a retry after a failed call, also in a
 * dialog opened again, is the same attempt and never uses a second credit.
 * Only one call runs at a time: the button is disabled while it runs, and a
 * second click that arrives before the page repaints is ignored as well.
 */
function useResetAttempt(
  connectionId: string,
  onRedeem: RedeemCodexResetCredit,
): ResetAttempt {
  const [isOpen, setIsOpen] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [result, setResult] = useState<CodexResetRedeemResult | null>(null);
  const attemptKey = useRef<string | null>(null);
  const isCalling = useRef(false);

  function open(): void {
    attemptKey.current ??= createRandomUuid();
    setResult(null);
    setIsOpen(true);
  }

  function handleOpenChange(nextIsOpen: boolean): void {
    // A running call cannot be taken back, so its dialog stays until it ends.
    if (isCalling.current) return;
    if (nextIsOpen) open();
    else setIsOpen(false);
  }

  async function redeem(): Promise<void> {
    const key = attemptKey.current;
    if (isCalling.current || key === null) return;
    isCalling.current = true;
    setIsRunning(true);
    try {
      const outcome = await onRedeem(connectionId, key);
      if (outcome !== "failed") attemptKey.current = null;
      setResult(outcome);
    } finally {
      isCalling.current = false;
      setIsRunning(false);
    }
  }

  function confirm(): void {
    void redeem();
  }

  return { isOpen, isRunning, result, open, handleOpenChange, confirm };
}

/**
 * The line of a card that names the reset credits and offers to redeem one.
 * @remarks
 * Anyone who sees the card sees the number and the soonest expiry; only an
 * administrator gets the button, and the server checks the right again.
 */
function CodexResetCreditRow({
  credits,
  onOpen,
}: {
  readonly credits: CodexResetCredits;
  readonly onOpen: () => void;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const count = credits.availableCount;
  const summary =
    credits.expiresAt === null
      ? t("agentsPage.codex.resetCredit.summary", { count })
      : t("agentsPage.codex.resetCredit.summaryExpires", {
          count,
          date: formatQuotaExpiryDate(
            new Date(credits.expiresAt),
            new Date(),
            i18n.language,
          ),
        });
  return (
    <div
      data-quota-reset-credits={count}
      className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 pb-3"
    >
      <p className="min-w-0 text-xs text-muted-foreground">{summary}</p>
      {credits.canRedeem ? (
        <Button variant="outline" size="xs" onClick={onOpen}>
          {t("agentsPage.codex.resetCredit.action")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Asks for the explicit confirmation of a redemption and tells how it ended.
 * @remarks
 * It stays mounted with the card, so the result remains readable when the
 * reloaded card has no credit left and its line is gone. Every outcome of
 * Codex has its own text, and a failed call has one of its own.
 */
function CodexResetCreditDialog({
  name,
  attempt,
}: {
  readonly name: string;
  readonly attempt: ResetAttempt;
}): React.ReactElement {
  const { t } = useTranslation();
  const { result, isRunning } = attempt;
  const isFinished = result !== null && result !== "failed";
  const description = isFinished
    ? t(`agentsPage.codex.resetCredit.outcome.${result}`)
    : t("agentsPage.codex.resetCredit.confirm", { name });
  return (
    <Dialog open={attempt.isOpen} onOpenChange={attempt.handleOpenChange}>
      <DialogContent>
        <DialogTitle className="text-lg font-semibold">
          {t("agentsPage.codex.resetCredit.title")}
        </DialogTitle>
        <DialogDescription
          aria-live="polite"
          className="mt-3 text-sm leading-relaxed text-muted-foreground"
        >
          {description}
        </DialogDescription>
        {result === "failed" ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {t("agentsPage.codex.resetCredit.failed")}
          </p>
        ) : null}
        <footer className="mt-6 flex justify-end gap-2">
          <Button
            variant="ghost"
            disabled={isRunning}
            onClick={() => attempt.handleOpenChange(false)}
          >
            {t(
              isFinished
                ? "agentsPage.codex.resetCredit.close"
                : "agentsPage.codex.resetCredit.cancel",
            )}
          </Button>
          {isFinished ? null : (
            <Button
              variant="destructive"
              isPending={isRunning}
              onClick={attempt.confirm}
            >
              {t(
                result === "failed"
                  ? "agentsPage.codex.resetCredit.retry"
                  : "agentsPage.codex.resetCredit.action",
              )}
            </Button>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
