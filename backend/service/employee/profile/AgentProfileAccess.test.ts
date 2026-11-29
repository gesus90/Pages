import { expect, it } from "vitest";

import { AgentProfileAccess } from "./AgentProfileAccess";

import type { AgentProfileRightsInput } from "./AgentProfileAccess";
import type { AccountAccess } from "@/definition/Authorization";

function account(overrides: Partial<AccountAccess>): AccountAccess {
  return {
    userId: "reader",
    role: null,
    isAdmin: false,
    mode: "role",
    firstName: "Rita",
    lastName: "Reader",
    isActive: true,
    departments: [],
    managedDepartments: [],
    allDepartments: false,
    allProjects: false,
    hasHadDepartment: false,
    ...overrides,
  };
}

function rights(
  overrides: Partial<AgentProfileRightsInput>,
): AgentProfileRightsInput {
  return {
    reader: account({}),
    agentIds: ["a1", "a2", "a3"],
    groups: [],
    projectsByUser: new Map(),
    ...overrides,
  };
}

it("lets an administrator read every agent and hides credentials", () => {
  const access = new AgentProfileAccess(
    rights({
      reader: account({ isAgent: true, hasAgentAdministratorRights: true }),
    }),
    "ui",
  );

  expect(access.isAdministrator).toBe(true);
  expect([...access.agentIds]).toEqual(["a1", "a2", "a3"]);
  expect(access.canRead("a2")).toBe(true);
  expect(access.hiddenFields).toEqual(["credentials"]);
});

it("lets nobody read when the reader is inactive", () => {
  const access = new AgentProfileAccess(
    rights({
      reader: account({ isActive: false }),
      groups: [
        { id: "g", name: "G", memberIds: ["a1"], leaderIds: ["reader"] },
      ],
    }),
    "ui",
  );

  expect(access.isAdministrator).toBe(false);
  expect(access.agentIds.size).toBe(0);
  expect(access.canRead("a1")).toBe(false);
  expect(access.hiddenFields).toContain("memory");
});

it("lets a group leader read the agents of the led group only", () => {
  const access = new AgentProfileAccess(
    rights({
      groups: [
        {
          id: "g1",
          name: "Led",
          memberIds: ["a1", "human"],
          leaderIds: ["reader"],
        },
        { id: "g2", name: "Other", memberIds: ["a2"], leaderIds: ["x"] },
        { id: "g3", name: "None", memberIds: ["a3"] },
      ],
    }),
    "ui",
  );

  expect([...access.agentIds]).toEqual(["a1"]);
});

it("lets a project manager read the agents of the managed project", () => {
  const access = new AgentProfileAccess(
    rights({
      projectsByUser: new Map([
        [
          "reader",
          [
            { id: "p1", name: "One", role: "manager" },
            { id: "p2", name: "Two", role: "member" },
          ],
        ],
        ["a1", [{ id: "p1", name: "One", role: "member" }]],
        ["a2", [{ id: "p2", name: "Two", role: "member" }]],
      ]),
    }),
    "ui",
  );

  expect([...access.agentIds]).toEqual(["a1"]);
});
