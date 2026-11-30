import { describe, expect, it, vi } from "vitest";

import { AgentAssignmentTargetService } from "./AgentAssignmentTargetService";
import { AgentMilestoneService } from "./AgentMilestoneService";
import { AgentPlanWorkGate } from "./AgentPlanWorkGate";
import { AgentPlanningReadService } from "./AgentPlanningReadService";
import { createAgentPlanningServices } from "./AgentPlanningServices";
import { AgentTicketAnnouncer } from "./AgentTicketAnnouncer";
import { AgentTicketChecklistService } from "./AgentTicketChecklistService";
import { AgentTicketLinkService } from "./AgentTicketLinkService";
import { AgentTicketSearchService } from "./AgentTicketSearchService";
import { AgentTicketService } from "./AgentTicketService";
import { AgentTicketTransaction } from "./AgentTicketTransaction";
import { AgentTicketTreeService } from "./AgentTicketTreeService";

import type { AgentPlanningDependencies } from "./AgentPlanningServices";

vi.mock("./AgentAssignmentTargetService", () => ({
  AgentAssignmentTargetService: vi.fn(),
}));
vi.mock("./AgentMilestoneService", () => ({ AgentMilestoneService: vi.fn() }));
vi.mock("./AgentPlanWorkGate", () => ({ AgentPlanWorkGate: vi.fn() }));
vi.mock("./AgentPlanningReadService", () => ({
  AgentPlanningReadService: vi.fn(),
}));
vi.mock("./AgentTicketAnnouncer", () => ({ AgentTicketAnnouncer: vi.fn() }));
vi.mock("./AgentTicketChecklistService", () => ({
  AgentTicketChecklistService: vi.fn(),
}));
vi.mock("./AgentTicketLinkService", () => ({
  AgentTicketLinkService: vi.fn(),
}));
vi.mock("./AgentTicketSearchService", () => ({
  AgentTicketSearchService: vi.fn(),
}));
vi.mock("./AgentTicketService", () => ({ AgentTicketService: vi.fn() }));
vi.mock("./AgentTicketTransaction", () => ({
  AgentTicketTransaction: vi.fn(),
}));
vi.mock("./AgentTicketTreeService", () => ({
  AgentTicketTreeService: vi.fn(),
}));

describe("createAgentPlanningServices", () => {
  it("wires every service around one transaction and announcer", () => {
    const dependencies = {
      database: { name: "database" },
      users: { getById: vi.fn() },
      channel: "mcp",
      directory: "/data",
    } as unknown as AgentPlanningDependencies;

    const services = createAgentPlanningServices(dependencies);

    expect(AgentTicketTransaction).toHaveBeenCalledWith(
      dependencies.database,
      "mcp",
      "/data",
    );
    expect(AgentTicketAnnouncer).toHaveBeenCalledWith(dependencies);
    expect(AgentPlanWorkGate).toHaveBeenCalledWith(
      dependencies.database,
      dependencies.users,
    );
    const shared = vi.mocked(AgentMilestoneService).mock.calls[0][0];
    expect(shared.announcer).toBe(services.announcer);
    expect(vi.mocked(AgentTicketService).mock.calls[0][0]).toMatchObject({
      transaction: shared.transaction,
      announcer: shared.announcer,
    });
    for (const service of [
      AgentPlanningReadService,
      AgentTicketSearchService,
      AgentTicketTreeService,
      AgentAssignmentTargetService,
    ]) {
      expect(service).toHaveBeenCalledWith(dependencies);
    }
    for (const service of [
      AgentTicketLinkService,
      AgentTicketChecklistService,
    ]) {
      expect(vi.mocked(service).mock.calls[0][0]).toMatchObject({
        database: dependencies.database,
        transaction: shared.transaction,
      });
    }
    expect(Object.keys(services)).toHaveLength(9);
  });
});
