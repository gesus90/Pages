import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { ScrollViewport } from "@/app/components/ui/scroll-viewport";

/** What a chip of the dashboard counts. */
export type DashboardChipKind = "open" | "inProgress" | "review" | "projects";

/** A counter of the dashboard together with the list of exactly the entries it counts. */
export interface DashboardChip {
  readonly kind: DashboardChipKind;
  readonly count: number;
  /** Address of the list; it names every filter, so a saved filter cannot change the set. */
  readonly to: string;
}

interface DashboardStatusChipsProps {
  readonly chips: readonly DashboardChip[];
}

/** Width of the fade at an edge behind which more chips wait, in CSS pixels. */
const CHIP_FADE_SIZE = 32;

const CHIP_LABEL_KEYS: Readonly<Record<DashboardChipKind, string>> = {
  inProgress: "dashboard.chips.inProgress",
  open: "dashboard.chips.open",
  projects: "dashboard.chips.projects",
  review: "dashboard.chips.review",
};

/**
 * Renders the compact counters of the dashboard as links to the counted entries.
 * @remarks
 * The row never wraps: on a narrow screen it scrolls sideways and fades out at
 * the edge behind which more chips wait. Without chips, as while the dashboard
 * loads or after a failed load, nothing is rendered.
 * @param props - The chips in display order.
 * @returns The chip row, or `null` without chips.
 */
export function DashboardStatusChips({
  chips,
}: DashboardStatusChipsProps): React.ReactElement | null {
  const { t } = useTranslation();

  if (chips.length === 0) {
    return null;
  }

  return (
    <nav aria-label={t("dashboard.chips.label")}>
      <ScrollViewport
        as="ul"
        axis="horizontal"
        className="flex gap-2"
        fadeLeft={CHIP_FADE_SIZE}
        fadeMode="mask"
        fadeRight={CHIP_FADE_SIZE}
        hideScrollbar
      >
        {chips.map((chip) => (
          <li key={chip.kind} className="shrink-0">
            <Link
              className="inline-flex h-11 select-none items-center gap-2 rounded-full border border-border bg-surface px-4 text-sm font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:h-10"
              prefetch="intent"
              to={chip.to}
            >
              <span className="font-bold text-foreground tabular-nums">
                {chip.count}
              </span>
              {t(CHIP_LABEL_KEYS[chip.kind])}
            </Link>
          </li>
        ))}
      </ScrollViewport>
    </nav>
  );
}
