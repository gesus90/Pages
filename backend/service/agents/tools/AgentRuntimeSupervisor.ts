import type { AgentToolActivity, AgentToolId } from "@/definition/AgentTools";

interface ToolLease {
  readonly tools: readonly AgentToolId[];
  readonly activity: AgentToolActivity;
  /** Set for a lease nobody closes any more; it ends once this answers `false`. */
  readonly isHeld?: () => boolean;
}

/** Tracks the existing ACP engine's leases; it never starts another execution engine. */
export class AgentRuntimeSupervisor {
  private readonly leases = new Map<string, ToolLease>();

  /**
   * Pins tool generations until the existing closeout confirms process absence.
   * @remarks
   * Admission refuses a second start of a run whose reservation still exists,
   * so a retained lease of the same run is over and gives way to the new one.
   */
  public reserve(instanceId: string, tools: readonly AgentToolId[]): void {
    const lease = this.leases.get(instanceId);
    if (lease && !lease.isHeld) throw new Error("Duplicate tool runtime lease");
    this.leases.set(instanceId, {
      tools,
      activity: { instanceId, processId: null, sessionId: null },
    });
  }

  /**
   * Keeps the pin of a run whose end is not confirmed until its durable reservation is gone.
   * @param instanceId - The run left over by a restart or an unconfirmed closeout.
   * @param isHeld - Whether the durable reservation of the run still exists.
   * @param tools - The tools to pin when no lease of the run names its own ones.
   * @remarks
   * No session closes such a run, so nothing else would ever release its
   * pin. The reservation is asked on every read instead: as soon as the
   * recovery proved the end of the run, the pin no longer counts.
   */
  public retain(
    instanceId: string,
    isHeld: () => boolean,
    tools: readonly AgentToolId[] = [],
  ): void {
    const lease = this.leases.get(instanceId) ?? {
      tools,
      activity: { instanceId, processId: null, sessionId: null },
    };
    this.leases.set(instanceId, { ...lease, isHeld });
  }

  /** Records the actual process and ACP session milestones without prompts or credentials. */
  public identify(
    instanceId: string,
    changes: Partial<Omit<AgentToolActivity, "instanceId">>,
  ): void {
    const lease = this.leases.get(instanceId);
    if (lease)
      this.leases.set(instanceId, {
        ...lease,
        activity: { ...lease.activity, ...changes },
      });
  }

  /** Only a confirmed existing-engine closeout may release an occupied lease. */
  public release(instanceId: string): void {
    this.leases.delete(instanceId);
  }

  /** Returns safe activity for one tool, independently of installation/readiness status. */
  public activities(id: AgentToolId): readonly AgentToolActivity[] {
    this.dropEnded();
    return [...this.leases.values()]
      .filter((lease) => lease.tools.includes(id))
      .map((lease) => lease.activity);
  }

  private dropEnded(): void {
    for (const [instanceId, lease] of this.leases)
      if (lease.isHeld?.() === false) this.leases.delete(instanceId);
  }
}
