import { AgentError } from "./AgentErrors";

/** A fresh start waits: the end of an earlier run's processes is not confirmed, so its temporary job data stays. */
export class AgentPlanStartCleanupError extends AgentError {
  public readonly runIds: readonly string[];

  public constructor(runIds: readonly string[]) {
    super("plan_start_cleanup_unconfirmed");
    this.name = "AgentPlanStartCleanupError";
    this.runIds = runIds;
  }
}
