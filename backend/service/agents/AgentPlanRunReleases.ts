import { AgentError } from "@/backend/error/AgentErrors";
import {
  planRunRelease,
  releasableWorkspaceLocks,
} from "@/definition/AgentPlanRunRelease";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { AgentPlanControl } from "@/definition/AgentPlanControl";
import type { AgentPlanRunRelease } from "@/definition/AgentPlanRunRelease";
import type { PlanDependencies } from "./AgentPlanDependencies";
import type { AgentPlanService } from "./AgentPlanService";

/** The names of the plans whose reservations the reader may release; a plan the reader may no longer read is left out. */
async function holderPlanNames(
  dependencies: Pick<PlanDependencies, "access">,
  userId: string,
  planIds: ReadonlySet<string>,
): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>();

  for (const planId of planIds) {
    try {
      names.set(
        planId,
        (await dependencies.access.require(userId, planId)).name,
      );
    } catch (error: unknown) {
      if (!(error instanceof AgentError)) throw error;
    }
  }

  return names;
}

/**
 * Reads which reservations of ended runs a person may release for a run.
 * @param dependencies - Reads the holder plans with the rights of the person.
 * @param plans - Reads the reservations the plan page lists for the plan.
 * @param userId - The person; the plan rights are read again on every call.
 * @param run - The run the person looks at.
 * @returns The reservations with the names of their plans, or why there is
 * none; `undefined` where the plan page lists no reservations or the person
 * may no longer read the plan.
 * @remarks
 * It is the same list and the same rights as the plan page: a holder the
 * person may not read never appears, and the forced release of an
 * administrator is no part of it.
 */
export async function readPlanRunRelease(
  dependencies: Pick<PlanDependencies, "access">,
  plans: Pick<AgentPlanService, "control">,
  userId: string,
  run: AgentPlanRun,
): Promise<AgentPlanRunRelease | undefined> {
  let locks: AgentPlanControl["workspaceLocks"];

  try {
    locks = (await plans.control(userId, run.planId)).workspaceLocks;
  } catch (error: unknown) {
    if (error instanceof AgentError) return undefined;
    throw error;
  }

  if (locks === undefined) return undefined;

  const holderPlanIds = new Set(
    releasableWorkspaceLocks(run, locks).map((lock) => lock.planId),
  );

  return planRunRelease(
    run,
    locks,
    await holderPlanNames(dependencies, userId, holderPlanIds),
  );
}
