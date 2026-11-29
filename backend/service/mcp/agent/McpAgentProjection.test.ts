import { describe, expect, it, vi } from "vitest";

import {
  pageOf,
  projectActivity,
  projectAgent,
  projectAgentSummary,
  projectArchiveEntry,
  projectMemoryVersion,
  projectModelOption,
  projectTemplate,
  projectUsages,
} from "./McpAgentProjection";

import type * as EmployeeText from "@/backend/service/employee/AgentEmployeeText";
import type {
  AgentActivityEntry,
  AgentEmployee,
} from "@/definition/AgentEmployee";

vi.mock(
  "@/backend/service/employee/AgentEmployeeText",
  async (importOriginal) => {
    const original = await importOriginal<typeof EmployeeText>();
    return {
      ...original,
      databaseTimeToIso: (time: string | null): string | null =>
        time === "0-unreadable" ? null : original.databaseTimeToIso(time),
    };
  },
);

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function agent(cost: {
  spent: number;
  unknownSessions: number;
}): AgentEmployee {
  return stub<AgentEmployee>({
    id: "a1",
    username: "ada",
    displayName: "Ada",
    position: "Coder",
    avatarColor: "blue",
    avatarImageUrl: null,
    settings: {
      connectionId: "c",
      model: "m",
      reasoningEffort: "low",
      access: "read",
    },
    hasAdministratorRights: false,
    cost,
    roleId: "r",
    departmentIds: ["d"],
    memoryUsage: { archiveWords: 12 },
    learning: { isEnabled: true },
    isActive: true,
    revision: 3,
    createdAt: "c",
    updatedAt: "u",
    documents: { soul: "S", instructions: "I" },
    memory: "M",
  });
}

function entry(overrides: Partial<AgentActivityEntry>): AgentActivityEntry {
  return {
    id: "e",
    kind: "ticket",
    at: "2026-01-01T00:00:00.000Z",
    detail: "{}",
    link: null,
    cost: { state: "none", amount: null, isEstimated: false },
    ...overrides,
  };
}

describe("agent projections", () => {
  it("hides the cost when only unknown sessions exist", () => {
    expect(
      projectAgentSummary(agent({ spent: 0, unknownSessions: 2 }))
        .costUsdThisMonth,
    ).toBeNull();
    expect(
      projectAgentSummary(agent({ spent: 1.5, unknownSessions: 2 }))
        .costUsdThisMonth,
    ).toBe(1.5);
    expect(
      projectAgentSummary(agent({ spent: 0, unknownSessions: 0 }))
        .costUsdThisMonth,
    ).toBe(0);
  });

  it("adds the documents to a full agent", () => {
    expect(projectAgent(agent({ spent: 0, unknownSessions: 0 }))).toMatchObject(
      {
        soul: "S",
        agentInstructions: "I",
        memory: "M",
      },
    );
  });

  it("projects model options only with a connection", () => {
    const model = stub<Parameters<typeof projectModelOption>[0]>({
      model: "m",
      name: "Name",
      modelName: "Model",
      provider: "p",
      connectionId: "c",
      connectionName: "Conn",
      reasoningEfforts: ["low"],
    });
    expect(projectModelOption(model)).toMatchObject({
      name: "Model",
      connectionName: "Conn",
    });
    expect(
      projectModelOption({
        ...model,
        modelName: undefined,
        connectionName: undefined,
      }),
    ).toMatchObject({ name: "Name", connectionName: null });
    expect(
      projectModelOption({ ...model, connectionId: undefined }),
    ).toBeNull();
  });
});

describe("stored record projections", () => {
  it("projects usages, versions, archive entries and templates", () => {
    expect(
      projectUsages(
        stub({
          chatLists: 1,
          groups: [],
          ticketCount: 4,
          tickets: [],
          projects: [],
          plans: [],
        }),
      ),
    ).toMatchObject({ chatLists: 1, tickets: { count: 4, items: [] } });
    expect(
      projectMemoryVersion({
        id: "v",
        reason: "edit",
        createdAt: "2026-01-01T00:00:00.000Z",
        coreWords: 5,
        archiveWords: 1,
      }),
    ).toEqual({
      id: "v",
      createdAt: "2026-01-01T00:00:00.000Z",
      source: "edit",
      words: 5,
    });
    expect(
      projectMemoryVersion({
        id: "v",
        reason: "edit",
        createdAt: "0-unreadable",
        coreWords: 1,
        archiveWords: 1,
      }).createdAt,
    ).toBe("0-unreadable");
    const base = {
      id: "a",
      content: "Body",
      createdAt: "0-unreadable",
      source: null,
    };
    expect(projectArchiveEntry({ ...base, title: "" }).text).toBe("Body");
    expect(projectArchiveEntry({ ...base, title: "T" }).text).toBe("T\n\nBody");
    expect(
      projectTemplate({
        id: "t",
        name: "N",
        description: "D",
        content: "C",
        isDefault: true,
        createdAt: "",
        updatedAt: "",
      }),
    ).toEqual({
      id: "t",
      name: "N",
      description: "D",
      content: "C",
      isDefault: true,
    });
  });
});

describe("activity titles", () => {
  const title = (value: Partial<AgentActivityEntry>): string =>
    projectActivity(entry(value)).title;

  it("names sessions with and without a person and state", () => {
    expect(
      title({
        id: "session:1",
        detail: JSON.stringify({ person: "Bo", state: "done" }),
      }),
    ).toBe("Sitzung mit Bo (done)");
    expect(title({ id: "session:1", detail: "{}" })).toBe("Lernlauf");
  });

  it("names learning runs and administrator changes", () => {
    expect(
      title({
        kind: "learning",
        detail: JSON.stringify({ status: "updated" }),
      }),
    ).toBe("Lernlauf (updated)");
    expect(title({ kind: "learning", detail: "{}" })).toBe("Lernlauf");
    expect(title({ kind: "administrator_granted" })).toBe(
      "Administratorrechte erteilt",
    );
    expect(title({ kind: "administrator_revoked" })).toBe(
      "Administratorrechte entzogen",
    );
  });

  it("names ticket changes with or without key and message", () => {
    expect(
      title({ detail: JSON.stringify({ key: "K-1", message: "M" }) }),
    ).toBe("K-1: M");
    expect(title({ detail: JSON.stringify({ message: "M" }) })).toBe("M");
    expect(title({ detail: "{}" })).toBe("");
  });

  it("treats unreadable details as absent", () => {
    expect(title({ detail: "not json" })).toBe("");
    expect(title({ detail: "5" })).toBe("");
    expect(title({ detail: "null" })).toBe("");
    expect(title({ detail: JSON.stringify({ message: 5 }) })).toBe("");
  });

  it("rethrows a failure that is not a syntax error", () => {
    expect(() =>
      projectActivity(entry({ detail: stub<string>(Symbol("detail")) })),
    ).toThrow(TypeError);
  });

  it("reports the known cost only", () => {
    expect(
      projectActivity(
        entry({ cost: { state: "known", amount: 2, isEstimated: false } }),
      ).costUsd,
    ).toBe(2);
    expect(projectActivity(entry({})).costUsd).toBeNull();
  });
});

describe("pageOf", () => {
  it("cuts pages and reports the next cursor", () => {
    expect(pageOf([1, 2, 3], { cursor: undefined, size: 2 })).toEqual({
      items: [1, 2],
      nextCursor: "2",
    });
    expect(pageOf([1, 2, 3], { cursor: "2", size: 2 })).toEqual({
      items: [3],
      nextCursor: null,
    });
  });
});
