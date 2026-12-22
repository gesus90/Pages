import { agentToolCombination } from "./AgentToolCombinations";
import { agentToolDependencyClosure } from "./AgentToolInventory";
import { providerToolIds } from "./AgentToolRegistry";

import type { AcpResourceScheduler } from "@/backend/service/agents/AcpResourceScheduler";
import type { AgentToolActivity, AgentToolId } from "@/definition/AgentTools";
import type { AgentToolManagerService } from "./AgentToolManagerService";

// Sign-ins, probes and other calls without a run share one name; their process tells them apart.
function runIdsOf(activity: AgentToolActivity): readonly string[] {
  if (activity.instanceId !== "local-operation") return [activity.instanceId];
  return activity.processId === null
    ? []
    : [`${activity.instanceId}:${activity.processId}`];
}

/**
 * Reads which runs use each combination of a CLI and its adapter now.
 * @param manager - The activities of this process.
 * @param resources - The durable reservations of every Pages process; a separate engine shows its runs only there.
 * @returns The IDs of the active runs of a tool's combination.
 * @remarks
 * Whether a process still belongs to a reservation with a failed cleanup is
 * unknown, and nothing announces its end. Such a leftover keeps the
 * generation it started with, so it does not count as an active run.
 */
export async function readActiveToolRuns(
  manager: Pick<AgentToolManagerService, "activities">,
  resources: Pick<AcpResourceScheduler, "reservations">,
): Promise<(id: AgentToolId) => readonly string[]> {
  const records = await resources.reservations();
  const uncertain = new Set(
    records
      .filter((record) => record.state === "cleanup_failed")
      .map((record) => record.instanceId),
  );
  const reserved = records.map((record) => ({
    instanceId: record.instanceId,
    tools: agentToolDependencyClosure([
      "node",
      ...providerToolIds(record.provider),
    ]),
  }));
  return (id) => {
    const { ids } = agentToolCombination(id);
    const local = ids.flatMap((toolId) =>
      manager.activities(toolId).flatMap(runIdsOf),
    );
    const durable = reserved
      .filter(({ tools }) => ids.some((toolId) => tools.has(toolId)))
      .map(({ instanceId }) => instanceId);
    return [...new Set([...local, ...durable])].filter(
      (runId) => !uncertain.has(runId),
    );
  };
}
