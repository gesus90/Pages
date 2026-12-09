import type { ForcedReleaseRefusal } from "@/definition/AgentPlanForcedRelease";

/** A forced release the server refuses; the refusal names the attempt, step or fact that decided. */
export class AgentPlanForcedReleaseError extends Error {
  public readonly refusal: ForcedReleaseRefusal;

  public constructor(refusal: ForcedReleaseRefusal) {
    super(`Agent plan forced release: ${refusal.code}`);
    this.name = "AgentPlanForcedReleaseError";
    this.refusal = refusal;
  }
}
