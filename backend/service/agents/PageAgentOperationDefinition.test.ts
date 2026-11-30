import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { emptyAgentConfiguration } from "@/definition/AgentConfiguration";

import {
  definitionKey,
  proposePageAgent,
  sharingEntry,
  toSharing,
} from "./PageAgentOperationDefinition";

import type { AgentConfiguration } from "@/definition/AgentConfiguration";
import type { PageAgent } from "@/definition/PageAgent";

const DIRECTORY = {
  persons: [],
  groups: [{ id: "g1", name: "Group" }],
  departments: [{ id: "d1", name: "Dept" }],
};

function sharedConfiguration(
  sharing: AgentConfiguration["sharing"],
): AgentConfiguration {
  return { ...emptyAgentConfiguration("person"), sharing };
}

function agent(
  configuration: AgentConfiguration,
  reason: PageAgent["availability"]["reason"] = null,
): PageAgent {
  return {
    id: "a",
    ownerId: "o",
    model: "m",
    canEdit: true,
    hasDeletedTargets: false,
    availability: { isUsable: true, reason, personalChoices: [] },
    provider: null,
    name: "Agent",
    modelProfileId: "mp",
    reasoningEffort: "low",
    configuration,
  };
}

describe("toSharing", () => {
  it("maps private, global and restricted requests", () => {
    expect(toSharing(undefined)).toEqual({ isGlobal: false, targets: [] });
    expect(
      toSharing({
        scope: "private",
        groupIds: [],
        departmentIds: [],
      }),
    ).toEqual({ isGlobal: false, targets: [] });
    expect(
      toSharing({ scope: "global", groupIds: [], departmentIds: [] }),
    ).toEqual({ isGlobal: true, targets: [] });
    const restricted = {
      scope: "restricted" as const,
      groupIds: ["g1"],
      departmentIds: ["d1"],
    };
    expect(toSharing(restricted, "and")).toEqual({
      isGlobal: false,
      targets: [
        { kind: "group", targetId: "g1" },
        { kind: "department", targetId: "d1" },
      ],
      operator: "and",
    });
    expect(toSharing({ ...restricted, operator: "or" }, "and").operator).toBe(
      "or",
    );
    expect(toSharing(restricted).operator).toBe("or");
  });
});

describe("sharingEntry", () => {
  it("describes global, private and restricted shares", () => {
    expect(sharingEntry({ isGlobal: true, targets: [] }, DIRECTORY).scope).toBe(
      "global",
    );
    expect(
      sharingEntry(
        { isGlobal: false, targets: [{ kind: "group", targetId: "gone" }] },
        DIRECTORY,
      ).scope,
    ).toBe("private");
    const restricted = sharingEntry(
      {
        isGlobal: false,
        targets: [
          { kind: "group", targetId: "g1" },
          { kind: "department", targetId: "d1" },
        ],
      },
      DIRECTORY,
    );
    expect(restricted).toEqual({
      scope: "restricted",
      operator: "or",
      groups: [{ id: "g1", name: "Group" }],
      departments: [{ id: "d1", name: "Dept" }],
    });
    expect(
      sharingEntry(
        {
          isGlobal: false,
          targets: [{ kind: "group", targetId: "g1" }],
          operator: "and",
        },
        DIRECTORY,
      ).operator,
    ).toBe("and");
  });
});

describe("definitionKey", () => {
  function key(sharing: AgentConfiguration["sharing"]): string {
    return definitionKey({
      name: "n",
      modelProfileId: "m",
      reasoningEffort: null,
      configuration: sharedConfiguration(sharing),
    });
  }

  it("ignores targets of private and global shares and orders targets", () => {
    const targets = [
      { kind: "group" as const, targetId: "b" },
      { kind: "group" as const, targetId: "a" },
    ];
    expect(key({ isGlobal: true, targets })).toBe(
      key({ isGlobal: true, targets: [] }),
    );
    expect(key({ isGlobal: false, targets })).toBe(
      key({ isGlobal: false, targets: [...targets].reverse() }),
    );
    expect(key({ isGlobal: false, targets })).toContain('"or"');
    expect(key({ isGlobal: false, targets, operator: "and" })).toContain(
      '"and"',
    );
  });
});

describe("proposePageAgent", () => {
  const base = sharedConfiguration({
    isGlobal: false,
    targets: [{ kind: "group", targetId: "g1" }],
    operator: "and",
  });

  it("keeps current values for absent fields", () => {
    const current = agent(base);
    const proposed = proposePageAgent(current, {});
    expect(proposed).toMatchObject({
      name: "Agent",
      modelProfileId: "mp",
      reasoningEffort: "low",
    });
    expect(proposed.configuration).toEqual(base);
  });

  it("applies requested fields", () => {
    const parameters = [
      {
        name: "p",
        type: "text" as const,
        description: "",
        isRequired: false,
        defaultValue: null,
      },
    ];
    const proposed = proposePageAgent(agent(base), {
      name: "New",
      modelProfileId: "other",
      reasoningEffort: null,
      instruction: "do",
      parameters,
      directoryParameter: "p",
      sharing: { scope: "restricted", groupIds: ["g2"], departmentIds: [] },
    });
    expect(proposed.name).toBe("New");
    expect(proposed.modelProfileId).toBe("other");
    expect(proposed.reasoningEffort).toBeNull();
    expect(proposed.configuration).toMatchObject({
      markdown: "do",
      parameters,
      directoryParameter: "p",
      sharing: {
        targets: [{ kind: "group", targetId: "g2" }],
        operator: "and",
      },
    });
  });

  it("falls back to the default operator for an unrestricted share", () => {
    const proposed = proposePageAgent(
      agent(sharedConfiguration({ isGlobal: true, targets: [] })),
      { sharing: { scope: "restricted", groupIds: ["g"], departmentIds: [] } },
    );
    expect(proposed.configuration.sharing.operator).toBe("or");
  });

  it("defaults the operator of a restricted share without one", () => {
    const proposed = proposePageAgent(
      agent(
        sharedConfiguration({
          isGlobal: false,
          targets: [{ kind: "group", targetId: "g1" }],
        }),
      ),
      { sharing: { scope: "restricted", groupIds: ["g"], departmentIds: [] } },
    );
    expect(proposed.configuration.sharing.operator).toBe("or");
  });

  it("applies parameter changes", () => {
    const proposed = proposePageAgent(agent(base), {
      parameterChanges: [],
    });
    expect(proposed.configuration.parameters).toEqual([]);
  });

  it("requires a model when the grant is denied", () => {
    const denied = agent(base, "agent_usage_denied");
    expect(() => proposePageAgent(denied, { name: "x" })).toThrow(
      AgentOperationError,
    );
    expect(
      proposePageAgent(denied, { modelProfileId: "new" }).modelProfileId,
    ).toBe("new");
  });
});
