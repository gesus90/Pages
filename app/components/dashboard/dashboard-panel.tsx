import { Link } from "react-router";

import { cn } from "@/app/lib/cn";
import { DashboardArrowRightIcon } from "@/app/components/dashboard/dashboard-icons";

interface DashboardPanelProps {
  readonly title: string;
  readonly titleId: string;
  /** Muted addition next to the title; it is shortened when the row runs out of room. */
  readonly titleNote?: string;
  readonly linkLabel?: string;
  readonly linkTo?: string;
  /** Shown in place of the link, such as the mark of a list that is not up to date. */
  readonly notice?: React.ReactNode;
  readonly className?: string;
  readonly children: React.ReactNode;
}

/**
 * Renders a dashboard panel with consistent rounding, padding, and surface.
 * @remarks
 * Every dashboard panel shares this frame so the panels keep identical visual
 * boundaries, gutters, and inner spacing. The link stands in the title row but
 * follows the content in the document, so the keyboard reaches the rows of a
 * panel before the link to all of them.
 */
export function DashboardPanel({
  title,
  titleId,
  titleNote,
  linkLabel,
  linkTo,
  notice,
  className,
  children,
}: DashboardPanelProps): React.ReactElement {
  const link =
    notice === undefined && linkLabel && linkTo
      ? { label: linkLabel, to: linkTo }
      : null;

  return (
    <section
      className={cn(
        "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 rounded-2xl bg-surface p-5 shadow-card xl:p-6",
        className,
      )}
      aria-labelledby={titleId}
    >
      <div className="mb-4 flex h-7 min-w-0 items-baseline gap-2.5">
        <h2
          id={titleId}
          className="shrink-0 text-lg font-bold tracking-tight text-foreground"
        >
          {title}
        </h2>
        {titleNote ? (
          <span className="min-w-0 truncate text-[13px] text-muted-foreground">
            {titleNote}
          </span>
        ) : null}
      </div>
      <div className="col-span-2 row-start-2 min-w-0">{children}</div>
      {notice === undefined ? null : (
        <div className="col-start-2 row-start-1 mb-4 flex h-7 items-center">
          {notice}
        </div>
      )}
      {link ? (
        <Link
          className="col-start-2 row-start-1 mb-4 inline-flex h-7 shrink-0 select-none items-center gap-1 rounded-sm text-sm font-medium text-primary outline-none transition-colors hover:text-primary-hover focus-visible:ring-2 focus-visible:ring-ring"
          to={link.to}
          prefetch="intent"
        >
          {link.label}
          <DashboardArrowRightIcon className="size-4" />
        </Link>
      ) : null}
    </section>
  );
}
