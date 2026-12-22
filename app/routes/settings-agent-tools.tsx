import { ChevronRight, Loader2, RefreshCw, Wrench } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useFetcher,
  useLoaderData,
  useRevalidator,
  useSubmit,
} from "react-router";

import { AutomationSwitch } from "@/app/components/automations/automation-switch";
import { useRegionFormatter } from "@/app/components/common/region-provider";
import { useLocalStateRoute } from "@/app/components/common/use-local-state-route";
import { canUpdateAgentTool } from "@/app/components/settings/agents/tools/agent-tool-actions";
import {
  AGENT_TOOLS_ACTION_PATH,
  AgentToolCard,
  agentToolFetcherKey,
  agentToolFormData,
} from "@/app/components/settings/agents/tools/agent-tool-card";
import { SettingsSectionHeader } from "@/app/components/settings/settings-layout";
import { Button } from "@/app/components/ui/button";
import { Input } from "@/app/components/ui/input";
import { Tooltip } from "@/app/components/ui/tooltip";
import { cn } from "@/app/lib/cn";
import {
  isCurrentLocalStateAudience,
  isLocalStateAudience,
} from "@/app/lib/local-state/local-state-audience";
import {
  loadLocalFirst,
  localStateRoute,
} from "@/app/lib/local-state/local-state-loader";
import { readRouteData } from "@/app/lib/local-state/route-data";
import { sendToBackend } from "@/app/lib/backend-request";
import {
  AGENT_TOOL_AUTOMATIC_FIELDS,
  AGENT_TOOL_AUTOMATIC_UPDATES,
  AGENT_TOOL_CHECK_UPDATES,
  isAgentToolUpdateTime,
} from "@/definition/AgentTools";

import type { LocalStateRouteKind } from "@/app/components/common/use-local-state-route";
import type { LocalStateAudience } from "@/app/lib/local-state/local-state-audience";
import type { WithLocalState } from "@/app/lib/local-state/local-state-loader";
import type {
  AgentToolAutomaticUpdatesView,
  AgentToolId,
  AgentToolKind,
  AgentToolView,
} from "@/definition/AgentTools";
import type { Route } from "./+types/settings-agent-tools";

/** The tool inventory together with the account and rights it was read for. */
export interface AgentToolsData {
  readonly tools: readonly AgentToolView[];
  readonly automatic: AgentToolAutomaticUpdatesView;
  readonly audience: LocalStateAudience;
}

/** One group of the tools card and the tool kinds it holds. */
interface ToolGroupDefinition {
  readonly id: "agents" | "acp" | "runtime" | "browser";
  readonly kinds: readonly AgentToolKind[];
}

/** The rights-checked endpoint of the tool inventory. */
const SETTINGS_AGENT_TOOLS_ENDPOINT = "/settings-api/agent-tools";

const TOOL_GROUPS: readonly ToolGroupDefinition[] = [
  { id: "agents", kinds: ["agent"] },
  { id: "acp", kinds: ["acp"] },
  { id: "runtime", kinds: ["runtime", "sandbox"] },
  { id: "browser", kinds: ["mcp", "browser"] },
];

// "Alle aktualisieren" appears only when it saves more than one click.
const MIN_TOOLS_FOR_UPDATE_ALL = 2;
const POLL_ACTIVE_MS = 1_000;
const POLL_IDLE_MS = 5_000;
// A typed time is saved after this pause, so its hour alone does not count yet.
const TIME_SAVE_DELAY_MS = 600;

function isAgentToolsData(value: unknown): value is AgentToolsData {
  return (
    typeof value === "object" &&
    value !== null &&
    "tools" in value &&
    Array.isArray(value.tools) &&
    "automatic" in value &&
    typeof value.automatic === "object" &&
    value.automatic !== null &&
    "audience" in value &&
    isLocalStateAudience(value.audience)
  );
}

/** The tool inventory, kept per account and rights, the admin mode included. */
const SETTINGS_AGENT_TOOLS_STATE: LocalStateRouteKind<AgentToolsData> = {
  // 6: the answer carries the daily automatic updates.
  schemaVersion: 6,
  isPayload: isAgentToolsData,
  isCurrent: (inventory) => isCurrentLocalStateAudience(inventory.audience),
  ownerOf: (inventory) => inventory.audience.userId,
  isRefused: () => false,
};

/**
 * Opens the tool inventory from the account's kept answer at once and asks the endpoint behind it.
 * @remarks
 * The endpoint enforces the same administrator rights as the server loader;
 * the polling of the page reads the endpoint as well.
 */
export async function clientLoader({
  request,
}: Route.ClientLoaderArgs): Promise<WithLocalState<AgentToolsData>> {
  const url = new URL(request.url);
  return loadLocalFirst(localStateRoute(url), SETTINGS_AGENT_TOOLS_STATE, () =>
    readRouteData({
      endpoint: `${SETTINGS_AGENT_TOOLS_ENDPOINT}${url.search}`,
      signal: request.signal,
      isPayload: isAgentToolsData,
    }),
  );
}

/** Sends a change of an agent tool to the API, which runs the page's action. */
export async function clientAction({
  request,
}: Route.ClientActionArgs): Promise<unknown> {
  return sendToBackend(request);
}

// One update moves a CLI together with its adapter, so each combination starts once.
function updateStarts(
  tools: readonly AgentToolView[],
): readonly AgentToolView[] {
  const covered = new Set<AgentToolId>();
  const starts: AgentToolView[] = [];
  for (const tool of tools) {
    if (covered.has(tool.id)) continue;
    starts.push(tool);
    covered.add(tool.id);
    for (const entry of tool.update.targetVersions) covered.add(entry.id);
  }
  return starts;
}

// The newest version search of any tool is the last time "Updates suchen" ran.
function lastSearchOf(tools: readonly AgentToolView[]): string | null {
  let latest: string | null = null;
  for (const { release } of tools) {
    if (release.checkedAt === null) continue;
    if (latest === null || Date.parse(release.checkedAt) > Date.parse(latest))
      latest = release.checkedAt;
  }
  return latest;
}

// Exactly one text: the server already chose the state that counts.
function AutomaticUpdatesStatus({
  automatic,
}: {
  readonly automatic: AgentToolAutomaticUpdatesView;
}): React.ReactElement {
  const { t } = useTranslation();
  const { formatDateTime } = useRegionFormatter();
  const { status, nextCheckAt } = automatic;
  const isProblem = status.kind === "failed" || status.kind === "skipped";
  // Right after switching on, the server has not named the next check yet.
  const isUndated =
    nextCheckAt === null &&
    (status.kind === "scheduled" || status.kind === "failed");
  return (
    <p
      aria-live="polite"
      className={cn(
        "mt-1 flex min-h-4 items-center gap-2 text-xs tabular-nums",
        isProblem ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {status.kind === "running" ? (
        <Loader2
          className="size-3.5 shrink-0 text-primary motion-safe:animate-spin"
          aria-hidden="true"
        />
      ) : null}
      {isUndated
        ? null
        : t(`agentTools.automatic.status.${status.kind}`, {
            ...status,
            date: formatDateTime(nextCheckAt),
          })}
    </p>
  );
}

function AutomaticUpdatesTime({
  time,
  timeZone,
  onSave,
}: {
  readonly time: string;
  readonly timeZone: string;
  /** Resolves once the page shows what the server saved. */
  readonly onSave: (time: string) => Promise<void>;
}): React.ReactElement {
  const { t } = useTranslation();
  const inputId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const pending = timer;
    return () => {
      if (pending.current !== null) clearTimeout(pending.current);
    };
  }, []);

  async function save(value: string): Promise<void> {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    try {
      if (isAgentToolUpdateTime(value) && value !== time) await onSave(value);
    } finally {
      // The field shows the saved time again, unless it was changed in the meantime.
      setDraft((current) => (current === value ? null : current));
    }
  }

  function handleChange(event: React.ChangeEvent<HTMLInputElement>): void {
    const { value } = event.target;
    setDraft(value);
    if (timer.current !== null) clearTimeout(timer.current);
    // An incomplete time reads as empty and waits for the rest or for leaving the field.
    timer.current = isAgentToolUpdateTime(value)
      ? setTimeout(() => void save(value), TIME_SAVE_DELAY_MS)
      : null;
  }

  function handleBlur(): void {
    if (draft !== null && (timer.current !== null || draft === ""))
      void save(draft);
  }

  return (
    <div className="mt-3.5 flex w-full items-center justify-between gap-3 border-t border-border pt-3.5 sm:mt-0 sm:w-auto sm:border-t-0 sm:pt-0">
      <label htmlFor={inputId} className="text-sm text-muted-foreground">
        {t("agentTools.automatic.dailyAt")}
      </label>
      <Tooltip content={t("agentTools.automatic.timeZone", { timeZone })}>
        {(tooltipId) => (
          <Input
            id={inputId}
            type="time"
            size="sm"
            required
            // 96 px hold the 24-hour clock; a browser that adds "AM" needs a little more.
            className="w-auto min-w-24"
            aria-describedby={tooltipId}
            value={draft ?? time}
            onChange={handleChange}
            onBlur={handleBlur}
          />
        )}
      </Tooltip>
    </div>
  );
}

// Every change is saved at once; until the server answered, the card shows what was sent.
function AutomaticUpdatesCard({
  automatic,
}: {
  readonly automatic: AgentToolAutomaticUpdatesView;
}): React.ReactElement {
  const { t } = useTranslation();
  const fetcher = useFetcher();
  const sent = fetcher.formData;
  const sentTime = sent?.get(AGENT_TOOL_AUTOMATIC_FIELDS.time);
  const isEnabled = sent
    ? sent.get(AGENT_TOOL_AUTOMATIC_FIELDS.enabled) === "true"
    : automatic.enabled;
  const time = isAgentToolUpdateTime(sentTime) ? sentTime : automatic.time;

  async function save(enabled: boolean, nextTime: string): Promise<void> {
    await fetcher.submit(
      {
        intent: AGENT_TOOL_AUTOMATIC_UPDATES,
        [AGENT_TOOL_AUTOMATIC_FIELDS.enabled]: String(enabled),
        [AGENT_TOOL_AUTOMATIC_FIELDS.time]: nextTime,
      },
      { method: "post", action: AGENT_TOOLS_ACTION_PATH },
    );
  }

  return (
    <section className="mb-6 flex min-h-18 flex-wrap items-center gap-x-3 rounded-xl bg-surface px-4 py-3.5 shadow-card ring-1 ring-border/70 sm:flex-nowrap">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-foreground">
          {t("agentTools.automatic.title")}
        </h3>
        {isEnabled ? <AutomaticUpdatesStatus automatic={automatic} /> : null}
      </div>
      <div className="flex shrink-0 sm:order-last sm:ml-3">
        <AutomationSwitch
          checked={isEnabled}
          label={t("agentTools.automatic.title")}
          onChange={() => void save(!isEnabled, time)}
        />
      </div>
      {isEnabled ? (
        <AutomaticUpdatesTime
          time={time}
          timeZone={automatic.timeZone}
          onSave={(nextTime) => save(true, nextTime)}
        />
      ) : null}
    </section>
  );
}

// Reads release metadata of the fixed official sources; nothing is installed by it.
function UpdateSearchButton(): React.ReactElement {
  const { t } = useTranslation();
  const fetcher = useFetcher<{ readonly ok: boolean }>();
  const isPending = fetcher.state !== "idle";
  return (
    <fetcher.Form method="post" action={AGENT_TOOLS_ACTION_PATH}>
      <Button
        type="submit"
        name="intent"
        value={AGENT_TOOL_CHECK_UPDATES}
        size="xs"
        variant="outline"
        disabled={isPending}
      >
        <RefreshCw
          className={cn("size-3.5", isPending && "motion-safe:animate-spin")}
          aria-hidden="true"
        />
        {t("agentTools.checkUpdates")}
      </Button>
    </fetcher.Form>
  );
}

// Starts every shown update at once, through the fetcher of each row so the rows show it.
function UpdateAllButton({
  tools,
}: {
  readonly tools: readonly AgentToolView[];
}): React.ReactElement | null {
  const { t } = useTranslation();
  const submit = useSubmit();
  const [isStarting, setIsStarting] = useState(false);

  async function startUpdates(): Promise<void> {
    setIsStarting(true);
    try {
      for (const tool of updateStarts(tools))
        await submit(agentToolFormData(tool, "update"), {
          method: "post",
          action: AGENT_TOOLS_ACTION_PATH,
          navigate: false,
          fetcherKey: agentToolFetcherKey(tool.id),
        });
    } finally {
      setIsStarting(false);
    }
  }

  if (tools.length < MIN_TOOLS_FOR_UPDATE_ALL) return null;
  return (
    <Button
      size="xs"
      isPending={isStarting}
      onClick={() => void startUpdates()}
    >
      {t("agentTools.updateAll", { count: tools.length })}
    </Button>
  );
}

function ToolsToolbar({
  tools,
}: {
  readonly tools: readonly AgentToolView[];
}): React.ReactElement {
  const { t } = useTranslation();
  const { formatDateTime } = useRegionFormatter();
  const lastSearch = lastSearchOf(tools);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <UpdateSearchButton />
      <UpdateAllButton tools={tools.filter(canUpdateAgentTool)} />
      <p className="w-full text-xs text-muted-foreground sm:w-auto">
        {lastSearch === null
          ? t("agentTools.release.state.not_checked")
          : t("agentTools.lastSearched", { date: formatDateTime(lastSearch) })}
      </p>
    </div>
  );
}

// A group stays mounted while closed, so open rows and their dialogs keep their state.
function ToolGroup({
  group,
  tools,
  waitingTools,
}: {
  readonly group: ToolGroupDefinition;
  readonly tools: readonly AgentToolView[];
  readonly waitingTools: readonly AgentToolId[];
}): React.ReactElement {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(true);
  const listId = useId();
  return (
    <section className="border-t border-border first:border-t-0">
      <h3>
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={listId}
          onClick={() => setIsOpen(!isOpen)}
          className="flex h-9 w-full cursor-pointer items-center gap-3 bg-muted/40 px-4 text-xs text-muted-foreground hover:bg-muted/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        >
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-120",
              isOpen && "rotate-90",
            )}
          />
          <span className="flex-1 text-left font-semibold">
            {t(`agentTools.groups.${group.id}`)}
          </span>
          <span>{t("agentTools.toolCount", { count: tools.length })}</span>
        </button>
      </h3>
      <ul id={listId} hidden={!isOpen}>
        {tools.map((tool) => (
          <AgentToolCard
            key={tool.id}
            tool={tool}
            isWaiting={waitingTools.includes(tool.id)}
          />
        ))}
      </ul>
    </section>
  );
}

// The card is not scrolling itself, so its shell carries radius, fill and ring and clips the rows' hover.
// The rows choose their layout by the width of this card, which a sidebar narrows as well.
function ToolsCard({
  tools,
  waitingTools,
}: {
  readonly tools: readonly AgentToolView[];
  readonly waitingTools: readonly AgentToolId[];
}): React.ReactElement {
  return (
    <div className="@container overflow-hidden rounded-xl bg-surface shadow-card ring-1 ring-border/70">
      {TOOL_GROUPS.map((group) => {
        const members = tools.filter((tool) => group.kinds.includes(tool.kind));
        return members.length === 0 ? null : (
          <ToolGroup
            key={group.id}
            group={group}
            tools={members}
            waitingTools={waitingTools}
          />
        );
      })}
    </div>
  );
}

/** Renders the Tools settings area: the daily automatic updates and the system-admin tool inventory with cached status polling and bounded actions. */
export default function SettingsAgentToolsRoute(): React.ReactElement {
  const { tools, automatic } = useLocalStateRoute(
    useLoaderData<typeof clientLoader>(),
    SETTINGS_AGENT_TOOLS_STATE,
  );
  const { t } = useTranslation();
  const { revalidate } = useRevalidator();
  const hasPendingWork =
    automatic.status.kind === "running" ||
    tools.some(
      (tool) => tool.installed === null || tool.operation?.state === "running",
    );
  const pollIntervalMs = hasPendingWork ? POLL_ACTIVE_MS : POLL_IDLE_MS;
  useEffect(() => {
    const timer = setInterval(() => {
      void revalidate();
    }, pollIntervalMs);
    return () => clearInterval(timer);
  }, [pollIntervalMs, revalidate]);
  return (
    <div className="space-y-3">
      <SettingsSectionHeader
        icon={<Wrench className="size-4" aria-hidden="true" />}
        title={t("settings.navigation.tools")}
      />
      <AutomaticUpdatesCard automatic={automatic} />
      <ToolsToolbar tools={tools} />
      <ToolsCard tools={tools} waitingTools={automatic.waitingTools} />
    </div>
  );
}
