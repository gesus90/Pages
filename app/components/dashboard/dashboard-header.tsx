import { MessageSquare } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { DashboardCreateTicketLink } from "@/app/components/dashboard/dashboard-create-ticket-link";
import { cn } from "@/app/lib/cn";

/** Shape shared by the quick actions: full width on phones, 40 px high from `sm` on. */
const ACTION_CLASSES =
  "inline-flex h-11 flex-1 select-none items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:h-10 sm:flex-none";

interface DashboardHeaderProps {
  readonly displayName: string;
  /** Local hour of the day, from 0 to 23, that selects the greeting. */
  readonly hour: number;
  /** Whether the account may create tickets; without the right the action is left out. */
  readonly canCreateTickets: boolean;
}

function getGreetingKey(hour: number): string {
  if (hour < 12) {
    return "dashboard.greeting.morning";
  }

  if (hour < 18) {
    return "dashboard.greeting.day";
  }

  return "dashboard.greeting.evening";
}

/** Renders the personalized greeting, the dashboard subtitle and the quick actions. */
export function DashboardHeader({
  displayName,
  hour,
  canCreateTickets,
}: DashboardHeaderProps): React.ReactElement {
  const { t } = useTranslation();

  return (
    <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        <h1 className="select-none text-3xl font-bold tracking-tight text-foreground xl:text-4xl">
          {t(getGreetingKey(hour), { name: displayName })}
        </h1>
        <p className="mt-1 text-base text-muted-foreground select-none">
          {t("dashboard.subtitle")}
        </p>
      </div>
      <nav
        className="flex shrink-0 gap-2"
        aria-label={t("dashboard.actions.label")}
      >
        <Link
          className={cn(
            ACTION_CLASSES,
            "border border-control-border bg-surface text-foreground hover:bg-surface-hover",
          )}
          prefetch="intent"
          to="/chat"
        >
          <MessageSquare className="size-4" aria-hidden="true" />
          {t("dashboard.actions.chat")}
        </Link>
        {canCreateTickets ? (
          <DashboardCreateTicketLink
            className={cn(
              ACTION_CLASSES,
              "bg-primary text-primary-foreground hover:bg-primary-hover",
            )}
          />
        ) : null}
      </nav>
    </header>
  );
}
