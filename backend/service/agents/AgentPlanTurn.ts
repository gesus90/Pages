import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

/** Waits for the group's earlier turns; a stop while waiting cancels the node before it starts. */
export async function waitForTurn(
  ready: Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  const cleanup = new AbortController();
  const stopped = new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), {
      once: true,
      signal: cleanup.signal,
    });
  });
  try {
    if (!signal.aborted) await Promise.race([ready, stopped]);
  } finally {
    cleanup.abort();
  }
  if (signal.aborted) throw new AgentPlanCancelledError();
}
