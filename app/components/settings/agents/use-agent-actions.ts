import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useFetcher } from "react-router";

import { showSuccessToast } from "@/app/components/ui/toast";

import type { AgentActionResult } from "@/app/lib/settings-actions/settings-agents-response.server";
import type { TFunction } from "i18next";

/**
 * Reads the message of a failed action.
 * @param t - The translation function of the caller.
 * @param result - The answer of the action, if one arrived.
 * @returns The message, or `null` when the action did not fail.
 * @remarks
 * A busy connection names what it waits for: a login, a change, a check or
 * catalog refresh, or the number of agent runs. Every other failure reads the
 * text of its code.
 */
export function readActionError(
  t: TFunction,
  result: AgentActionResult | undefined,
): string | null {
  if (result?.ok !== false) return null;
  if (result.busy)
    return t(`settings.agents.busy.${result.busy.reason}`, {
      count: result.busy.executions,
    });
  return t(`settings.agents.error.${result.error}`);
}

/** Sends explicit operations; only deletion uses a toast instead of inline results. */
export function useAgentActions(onRemoved: () => void): {
  readonly isPending: boolean;
  readonly pendingIntent: string | null;
  readonly error: Extract<AgentActionResult, { ok: false }>["error"] | null;
  /** The message of a failed action, with the reason of a busy connection. */
  readonly errorMessage: string | null;
  readonly result: AgentActionResult | undefined;
  readonly submit: (
    intent: string,
    id: string,
    fields?: Readonly<Record<string, string>>,
  ) => void;
} {
  const fetcher = useFetcher<AgentActionResult>();
  const handled = useRef<AgentActionResult | undefined>(undefined);
  const { t } = useTranslation();
  useEffect(() => {
    if (
      fetcher.state !== "idle" ||
      !fetcher.data ||
      fetcher.data === handled.current
    )
      return;
    handled.current = fetcher.data;
    if (fetcher.data.ok && fetcher.data.intent === "delete-connection") {
      showSuccessToast(t("settings.agents.removed"));
      onRemoved();
    }
  }, [fetcher.data, fetcher.state, onRemoved, t]);
  const result = fetcher.state === "idle" ? fetcher.data : undefined;
  return {
    isPending: fetcher.state !== "idle",
    pendingIntent: fetcher.formData?.get("intent")?.toString() ?? null,
    error: result?.ok === false ? result.error : null,
    errorMessage: readActionError(t, result),
    result,
    submit: (intent, id, fields = {}) => {
      void fetcher.submit(
        { intent, connectionId: id, ...fields },
        { method: "post" },
      );
    },
  };
}

export type AgentActions = ReturnType<typeof useAgentActions>;

/** Names the agents that blocked a rejected connection deletion, for display next to its error. */
export function readBlockingAgents(
  result: AgentActionResult | undefined,
): readonly string[] {
  if (result?.ok !== false) return [];
  return (result.usages ?? []).flatMap((usage) =>
    usage.kind === "agent" ? [usage.name] : [],
  );
}
