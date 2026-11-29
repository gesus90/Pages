import { useTranslation } from "react-i18next";

import { cn } from "@/app/lib/cn";

import { NOT_REPORTED, SidebarTitle } from "./console-sidebar-parts";

import type {
  AgentSessionContextUsage,
  AgentSessionView,
} from "@/definition/AgentSessionJournal";

/**
 * The share of the window in use, from 0 to 100.
 * @remarks
 * Without a reported occupancy or without a known window the share is 0, so
 * the bar stands empty until both values are known.
 */
function contextShare(context: AgentSessionContextUsage): number {
  const { contextUsed: used, contextLimit: limit } = context;
  if (used === null || limit === null || limit <= 0) return 0;
  return Math.min(100, (used / limit) * 100);
}

/** From this share on the bar warns; from the second one it signals an almost full window. */
const WARNING_SHARE = 85;
const DANGER_SHARE = 95;

/** The fill of the bar: the primary color, `warning` from 85 %, `destructive` from 95 %. */
function barFillClass(share: number): string {
  if (share >= DANGER_SHARE) return "bg-destructive";
  return share >= WARNING_SHARE ? "bg-warning" : "bg-primary";
}

/** The occupancy bar with a minimum 3 px fill when usage is positive. */
function ContextBar({
  share,
  label,
}: {
  readonly share: number;
  readonly label: string;
}): React.ReactElement {
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share)}
      data-context-bar=""
      className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-agent-console-track"
    >
      <div
        className={cn("h-full rounded-full", barFillClass(share))}
        style={{ width: share > 0 ? `max(3px, ${share}%)` : 0 }}
      />
    </div>
  );
}

/**
 * Formats the occupancy as "used / window".
 * @remarks
 * Before the first reported occupancy only the placeholder of the sidebar
 * stands; a reported 0 shows as `0 / window`. An unknown window keeps the
 * occupancy and shows the placeholder as its denominator.
 */
function contextValue(
  context: AgentSessionContextUsage,
  numbers: Intl.NumberFormat,
): string {
  const { contextUsed: used, contextLimit: limit } = context;
  if (used === null) return NOT_REPORTED;
  const limitText = limit === null ? NOT_REPORTED : numbers.format(limit);
  return `${numbers.format(used)} / ${limitText}`;
}

/**
 * The block "Kontext", exactly 60 px high: how much of the model's window the session occupies.
 * @remarks
 * The same block serves every provider. The session view holds the last
 * reported values of the selected attempt's model and takes a window the
 * adapter did not report from the model's catalog entry. The height comes
 * from the content alone, never from a fixed height: 12 px padding, the
 * 24 px title line, a 6 px gap, the 6 px bar and 12 px padding. The bar
 * always stands, empty until a value arrives, so the height does not change
 * with or without a value and the blocks below never move.
 */
export function ConsoleContextSection({
  view,
}: {
  readonly view: AgentSessionView;
}): React.ReactElement {
  const { t, i18n } = useTranslation();
  const title = t("plans.console.terminal.sidebar.context");
  const { context } = view;
  const numbers = new Intl.NumberFormat(i18n.language);
  return (
    <section
      aria-label={title}
      data-console-context=""
      className="min-w-0 shrink-0 py-3"
    >
      <SidebarTitle
        title={title}
        value={contextValue(context, numbers)}
        valueName="context"
      />
      <ContextBar share={contextShare(context)} label={title} />
    </section>
  );
}
