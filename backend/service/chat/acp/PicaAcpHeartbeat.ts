import { PicaAcpJobError } from "@/backend/error/PicaAcpJobError";
import { logCaughtError } from "@/backend/logging/Logger";
import { CHAT_HEARTBEAT_MS } from "@/definition/ChatJob";

import type {
  PlanSession,
  PlanSessionTurn,
} from "@/backend/agents/AgentPlanExecution";

/**
 * Monitors the current native session of one job, including adapter-started
 * follow-ups. A silent prompt has no deadline. Only a terminal process or
 * transport state can abort the job.
 */
export class PicaAcpHeartbeat {
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private isAlive: (() => boolean) | null = null;

  /** Combined with the owner's stop and shutdown signal for all work of the job. */
  public get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Connects the process and transport probe of the session being opened. */
  public connected(isAlive: () => boolean): void {
    this.isAlive = isAlive;
  }

  /** A closed ACP stream cannot be reattached to this prompt. */
  public closed(): void {
    this.isAlive = () => false;
  }

  /** Starts checking once the job owns a process, including a borrowed one. */
  public watch(session: PlanSession): void {
    const timer = setInterval(() => {
      if (this.isLost()) this.controller.abort("sessionLost");
    }, CHAT_HEARTBEAT_MS);
    this.timer = timer;
    timer.unref();
    // A late exit of a replaced session must never affect its replacement.
    void session.terminated
      ?.then(() => {
        if (timer === this.timer) this.closed();
      })
      .catch((error: unknown) => logCaughtError("PicaAcpHeartbeat", error));
  }

  /** Stops checking before close or return to the idle pool. */
  public release(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.isAlive = null;
  }

  /** Settles even if a dead runner never responds to cancellation. */
  public async waitForResponse<Response>(
    pending: Promise<Response>,
    signal: AbortSignal,
  ): Promise<Response> {
    let abort: (() => void) | undefined;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(new PicaAcpJobError("cancelled"));
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    try {
      return await Promise.race([pending, cancelled]);
    } catch (error: unknown) {
      if (!signal.aborted && this.isLost())
        throw new PicaAcpJobError("sessionLost");
      throw error;
    } finally {
      if (abort) signal.removeEventListener("abort", abort);
    }
  }

  /** Preserves precise provider diagnostics when process exit also ended a turn. */
  public async waitForTurn(
    pending: Promise<PlanSessionTurn>,
    signal: AbortSignal,
  ): Promise<PlanSessionTurn> {
    const result = await this.waitForResponse(pending, signal);
    if (
      this.isLost() &&
      (result.errorCode?.endsWith("acp_session_failed") ||
        (result.failure !== null && result.errorCode === null))
    )
      throw new PicaAcpJobError("sessionLost");
    return result;
  }

  private isLost(): boolean {
    return this.isAlive?.() === false;
  }
}
