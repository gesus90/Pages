import { AgentBusyError } from "@/backend/error/AgentBusyError";
import { AgentError } from "@/backend/error/AgentErrors";

import type { AgentCheckKind } from "@/definition/AgentConnection";

/** Operations that change the sign-in or the stored connection and therefore run alone. */
type OperationKind = "login" | "write";

/** Operations that only read with the connection: a catalog refresh or a check. */
export type AgentReadKind = "catalog" | `check:${AgentCheckKind}`;

/**
 * Shares the operation locks of a connection between login, logout, connection
 * mutations, checks, catalog refreshes and agent runs.
 * @remarks
 * A login or mutation runs alone. A check or catalog refresh only reads: it
 * runs beside agent runs and beside reads of another kind, and requests of
 * the same kind share one operation. Agent runs wait for neither.
 */
export class AgentOperationRegistry {
  private readonly operations = new Map<string, OperationKind>();
  private readonly executions = new Map<string, Set<symbol>>();
  private readonly reads = new Map<
    string,
    Map<AgentReadKind, Promise<unknown>>
  >();

  /**
   * Acquires synchronously so competing requests cannot pass an asynchronous preflight.
   * @param id - The connection.
   * @param kind - A login, or any other change of the connection.
   * @returns The release of the lock.
   * @throws {AgentBusyError} While a login, a mutation, a check, a catalog
   * refresh or an agent run uses the connection; the error names which.
   */
  public acquire(id: string, kind: OperationKind): () => void {
    const current = this.operations.get(id);
    if (current) throw new AgentBusyError(current);
    const executions = this.activeExecutions(id);
    if (executions > 0) throw new AgentBusyError("executions", executions);
    if (this.reads.has(id)) throw new AgentBusyError("read");
    this.operations.set(id, kind);
    return () => {
      this.operations.delete(id);
    };
  }

  /** Parallel reads of one model connection prevent login or credential mutations until all settle. */
  public acquireExecution(id: string): () => void {
    const current = this.operations.get(id);
    if (current)
      throw new AgentError(
        current === "login" ? "login_in_progress" : "check_in_progress",
      );
    const token = Symbol(id);
    const running = this.executions.get(id) ?? new Set<symbol>();
    running.add(token);
    this.executions.set(id, running);
    return () => {
      running.delete(token);
      if (running.size === 0) this.executions.delete(id);
    };
  }

  /** How many agent runs use the connection right now. */
  public activeExecutions(id: string): number {
    return this.executions.get(id)?.size ?? 0;
  }

  /**
   * Runs a check or catalog refresh, or joins the running one of the same kind.
   * @param id - The connection.
   * @param kind - What is read; requests of one kind share one operation.
   * @param operation - The read, started only when none of this kind runs.
   * @returns The result of the operation. A request that joins receives the
   * same promise, and with it the same result or the same error.
   * @throws {AgentBusyError} Rejects while a login or a mutation of the
   * connection runs.
   * @remarks
   * Agent runs neither refuse a read nor are refused or ended by one. Until
   * the read settles, a login or mutation of the connection is refused.
   */
  public read<Result>(
    id: string,
    kind: AgentReadKind,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    const current = this.operations.get(id);
    if (current) return Promise.reject(new AgentBusyError(current));
    const running =
      this.reads.get(id) ?? new Map<AgentReadKind, Promise<unknown>>();
    const shared = running.get(kind);
    // Requests of one kind start the same operation, so the shared result has the type this caller expects.
    if (shared) return shared as Promise<Result>;
    // A promise calls back asynchronously, so the release never precedes the
    // registration below, even when the operation fails at once.
    const started = new Promise<Result>((resolve) => {
      resolve(operation());
    }).finally(() => {
      running.delete(kind);
      if (running.size === 0) this.reads.delete(id);
    });
    running.set(kind, started);
    this.reads.set(id, running);
    return started;
  }

  /** Releases the lock on both success and failure. */
  public async run<Result>(
    id: string,
    kind: OperationKind,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    const release = this.acquire(id, kind);
    try {
      return await operation();
    } finally {
      release();
    }
  }
}
