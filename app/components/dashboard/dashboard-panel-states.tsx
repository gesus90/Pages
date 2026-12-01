import { CircleAlert, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/app/components/ui/button";
import { cn } from "@/app/lib/cn";

/**
 * What a block of the dashboard has to show: the answer of the server, the
 * placeholder rows of the first load, or a failed load.
 */
export type DashboardBlockState = "ready" | "loading" | "failed";

interface DashboardPanelMessageProps {
  readonly icon: React.ReactNode;
  readonly text: string;
  /** A failed load is drawn in the destructive tone, so it never reads as an empty list. */
  readonly isFailure?: boolean;
  /** The action below the text, when the state offers one. */
  readonly children?: React.ReactNode;
}

interface DashboardLoadFailureProps {
  readonly text: string;
  readonly isRetrying: boolean;
  readonly onRetry: () => void;
}

/**
 * Renders the centered message of a block without rows.
 * @param props - Icon, text, tone and the optional action.
 * @returns The message, at least as high as three rows.
 */
export function DashboardPanelMessage({
  icon,
  text,
  isFailure = false,
  children,
}: DashboardPanelMessageProps): React.ReactElement {
  return (
    <div
      className="flex min-h-45 flex-col items-center justify-center gap-3 px-2 py-4 text-center"
      role={isFailure ? "alert" : undefined}
    >
      <span
        className={cn(
          "inline-flex size-10 select-none items-center justify-center rounded-full",
          isFailure
            ? "bg-destructive-subtle text-destructive"
            : "bg-muted text-muted-foreground",
        )}
      >
        {icon}
      </span>
      <p className="text-sm text-muted-foreground">{text}</p>
      {children}
    </div>
  );
}

/**
 * Renders the failed load of a block with the action that reads it again.
 * @param props - Text of the block, the retry action and whether it is running.
 * @returns The failure message.
 */
export function DashboardLoadFailure({
  text,
  isRetrying,
  onRetry,
}: DashboardLoadFailureProps): React.ReactElement {
  const { t } = useTranslation();

  return (
    <DashboardPanelMessage
      icon={<CircleAlert className="size-5" aria-hidden="true" />}
      isFailure
      text={text}
    >
      <Button
        className="h-9 min-h-9 gap-2 rounded-lg border-control-border px-3 text-sm xl:text-sm"
        isPending={isRetrying}
        onClick={onRetry}
        variant="outline"
      >
        {isRetrying ? null : (
          <RefreshCw className="size-4" aria-hidden="true" />
        )}
        {t("dashboard.retry")}
      </Button>
    </DashboardPanelMessage>
  );
}

/** Renders the mark of a list that could not be read again and may be out of date. */
export function DashboardOutdatedMark(): React.ReactElement {
  const { t } = useTranslation();

  return (
    <span className="inline-flex h-6 select-none items-center gap-1.5 rounded-full bg-warning-subtle px-2.5 text-xs font-medium whitespace-nowrap text-warning">
      <RefreshCw className="size-3.5" aria-hidden="true" />
      {t("dashboard.outdated")}
    </span>
  );
}
