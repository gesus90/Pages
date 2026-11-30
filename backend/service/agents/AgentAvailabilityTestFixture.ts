import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AuthorizationRepository } from "@/backend/database/repositories/AuthorizationRepository";
import { UserGroupRepository } from "@/backend/database/repositories/UserGroupRepository";
import { AgentProfileRepository } from "@/backend/database/repositories/agent/AgentProfileRepository";
import { emptyAgentConfiguration } from "@/definition/AgentConfiguration";

import { AgentAvailabilityService } from "./AgentAvailabilityService";
import { AgentContentAccess } from "./AgentContentAccess";
import { AgentOperationRegistry } from "./AgentOperationRegistry";

import type { AccountAccess } from "@/definition/Authorization";
import type { AgentProfile } from "@/definition/AgentProfile";
import type { AgentSimulationMode } from "@/backend/agents/simulation/AgentSimulationMode";
import type { AgentProviderId } from "@/definition/AgentConnection";
import type { ProfileDependencies } from "./AgentProfileService";

/**
 * Builds an object of a class without running its constructor.
 * @param type - The class whose prototype the object takes.
 * @param members - The members the scenario needs.
 * @returns The object, typed as the class.
 */
export function fakeOf<T extends object>(
  type: { readonly prototype: T },
  members: Partial<T>,
): T {
  return Object.assign(Object.create(type.prototype), members);
}

export const ACCOUNT: AccountAccess = {
  userId: "u1",
  role: null,
  isAdmin: false,
  mode: "role",
  firstName: "A",
  lastName: "B",
  isActive: true,
  departments: [],
  managedDepartments: [],
  allDepartments: false,
  allProjects: false,
  hasHadDepartment: false,
};

export const SHARED = emptyAgentConfiguration("system");
export const PERSONAL = emptyAgentConfiguration("person");

/**
 * Builds an active agent profile that one person may use.
 * @param overrides - Fields the scenario changes.
 * @returns The profile.
 */
export function profileOf(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "p1",
    name: "Agent",
    connectionId: "c1",
    model: "m1",
    reasoningEffort: null,
    isActive: true,
    purposes: ["agent"],
    targets: [{ kind: "person", targetId: "u1" }],
    configuration: SHARED,
    ...overrides,
  };
}

/** What a scenario changes in the availability service fixture. */
export interface Setup {
  readonly profiles?: readonly AgentProfile[];
  readonly account?: AccountAccess | null;
  readonly providers?: Readonly<Record<string, AgentProviderId>>;
  readonly withContent?: boolean;
  readonly simulation?: AgentSimulationMode;
}

/**
 * Builds the availability service on fake persistence.
 * @param setup - The profiles, account and connections of the scenario.
 * @param canReadProject - The project read check of the content access.
 * @returns The service.
 */
export function serviceOf(
  setup: Setup,
  canReadProject: AgentContentAccess["canReadProject"],
): AgentAvailabilityService {
  const account = setup.account === undefined ? ACCOUNT : setup.account;
  const providers = setup.providers ?? {};
  const dependencies: ProfileDependencies = {
    profiles: fakeOf(AgentProfileRepository, {
      list: async () => setup.profiles ?? [],
    }),
    connections: fakeOf(AgentConnectionRepository, {
      find: async (id) => {
        const provider = providers[id];
        return provider === undefined
          ? null
          : {
              isActive: true,
              id,
              name: id,
              provider,
              hasApiKey: true,
              testModel: null,
              reasoningEffort: null,
              cliLoggedInAt: null,
              cliAccountLabel: null,
              updatedAt: "2026-01-01",
            };
      },
    }),
    authorization: fakeOf(AuthorizationRepository, {
      snapshot: async () => ({
        roles: [],
        departments: [],
        accounts: account === null ? [] : [account],
      }),
    }),
    groups: fakeOf(UserGroupRepository, {
      findIdsByMember: async () => ["g1"],
    }),
    operations: new AgentOperationRegistry(),
    ...(setup.withContent === false
      ? {}
      : {
          content: fakeOf(AgentContentAccess, {
            canReadProject,
          }),
        }),
    ...(setup.simulation ? { simulation: setup.simulation } : {}),
  };
  return new AgentAvailabilityService(dependencies);
}
