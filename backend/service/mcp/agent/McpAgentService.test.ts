import { describe, expect, it, vi } from "vitest";

import { McpAgentService } from "./McpAgentService";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { PERSON_COLORS } from "@/definition/PersonColor";

import type { AgentEmployeeAdministration } from "@/backend/service/employee/AgentEmployeeAdministration";
import type { AgentTemplateService } from "@/backend/service/employee/AgentTemplateService";
import type {
  AgentActivityEntry,
  AgentEmployee,
} from "@/definition/AgentEmployee";
import type {
  McpAgentCreateRequest,
  McpAgentUpdateRequest,
} from "./McpAgentRequest";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

function agent(overrides: Record<string, unknown> = {}): AgentEmployee {
  return stub<AgentEmployee>({
    id: "a1",
    username: "ada",
    displayName: "Ada Byron",
    position: "Coder",
    avatarColor: null,
    avatarImageUrl: null,
    settings: {
      connectionId: "c1",
      model: "m1",
      reasoningEffort: "low",
      access: "read_only",
      disabledToolGroups: [],
    },
    hasAdministratorRights: false,
    cost: { spent: 1, unknownSessions: 0 },
    roleId: "employee",
    departmentIds: ["d1"],
    memoryUsage: { archiveWords: 0 },
    memoryLimits: { memoryCharacters: 5000, dreamCharacters: 5000 },
    learning: { isEnabled: true },
    voice: { voiceId: null, speedTenths: 10 },
    isActive: true,
    revision: 3,
    createdAt: "c",
    updatedAt: "u",
    documents: { soul: "S", instructions: "I" },
    memory: "M",
    ...overrides,
  });
}

function activity(id: string): AgentActivityEntry {
  return {
    id,
    kind: "ticket",
    at: "t",
    detail: "{}",
    link: null,
    cost: { state: "none", amount: null, isEstimated: false },
  };
}

const archive = [
  {
    id: "1",
    title: "Alpha",
    content: "first note",
    createdAt: "x",
    source: null,
  },
  {
    id: "2",
    title: "Beta",
    content: "second note",
    createdAt: "x",
    source: null,
  },
];

function fixture(overrides: Record<string, unknown> = {}): {
  service: McpAgentService;
  administration: Record<string, ReturnType<typeof vi.fn>>;
  templates: Record<string, ReturnType<typeof vi.fn>>;
} {
  const administration = {
    employees: vi.fn(async () => [
      agent(),
      agent({
        id: "a2",
        displayName: "Bob",
        username: "bob",
        position: null,
        isActive: false,
      }),
    ]),
    page: vi.fn(async () => ({
      models: [
        {
          connectionId: "c1",
          model: "m1",
          name: "N",
          provider: "p",
          reasoningEfforts: [],
        },
        { model: "m2", name: "N", provider: "p", reasoningEfforts: [] },
      ],
    })),
    choices: vi.fn(async () => ({
      roles: [{ id: "r", name: "Role", extra: 1 }],
      departments: [{ id: "d", name: "Dept", extra: 1 }],
    })),
    create: vi.fn(async () => "a1"),
    detail: vi.fn(async () => ({
      agent: agent(),
      memoryDetails: {
        versions: [
          {
            id: "v",
            reason: "edit",
            createdAt: "x",
            coreWords: 2,
            archiveWords: 0,
          },
        ],
        archive,
      },
      activity: Array.from({ length: 30 }, (_, index) => activity(`e${index}`)),
    })),
    setActive: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    setAvatar: vi.fn(async () => undefined),
    removeAvatar: vi.fn(async () => undefined),
    removalScope: vi.fn(async () => ({
      agent: agent(),
      usages: {
        chatLists: 0,
        groups: [],
        ticketCount: 0,
        tickets: [],
        projects: [],
        plans: [],
      },
      isRunning: false,
    })),
    remove: vi.fn(async () => undefined),
    restoreMemory: vi.fn(async () => undefined),
    ...overrides,
  };
  const templates = {
    list: vi.fn(async () => ({
      templates: [
        {
          id: "t1",
          name: "T",
          description: "D",
          content: "From template",
          isDefault: false,
        },
      ],
    })),
    find: vi.fn(async (id: string) =>
      id === "t1" ? { content: "From template" } : null,
    ),
  };
  return {
    service: new McpAgentService(
      stub<AgentEmployeeAdministration>(administration),
      stub<AgentTemplateService>(templates),
    ),
    administration,
    templates,
  };
}

/** The change a mocked update received first. */
function changeOf(update: ReturnType<typeof vi.fn> | undefined): unknown {
  const call: unknown[] | undefined = update?.mock.calls[0];
  return call?.[2];
}

const creation: McpAgentCreateRequest = {
  name: "Ada",
  username: "ada",
  position: "Coder",
  model: { connectionId: "c1", modelId: "m1" },
  access: "read_only",
  roleId: "employee",
};

describe("McpAgentService listing", () => {
  it("filters by text and status", async () => {
    const { service } = fixture();
    expect((await service.list("u", {})).agents).toHaveLength(2);
    expect((await service.list("u", { text: " BOB " })).agents).toHaveLength(1);
    expect((await service.list("u", { text: "coder" })).agents).toHaveLength(1);
    expect(
      (await service.list("u", { status: "inactive" })).agents[0]?.id,
    ).toBe("a2");
    expect((await service.list("u", { status: "active" })).agents[0]?.id).toBe(
      "a1",
    );
  });

  it("answers the options and drops models without a connection", async () => {
    const options = await fixture().service.options("u");
    expect(options.models).toHaveLength(1);
    expect(options.roles).toEqual([{ id: "r", name: "Role" }]);
    expect(options.departments).toEqual([{ id: "d", name: "Dept" }]);
    expect(options.templates).toHaveLength(1);
  });
});

describe("McpAgentService create", () => {
  it("creates with defaults", async () => {
    const { service, administration } = fixture();
    const result = await service.create("u", creation);
    expect(result.agent.id).toBe("a1");
    expect(administration.create).toHaveBeenCalledWith(
      "u",
      expect.objectContaining({ documents: { soul: "", instructions: "" } }),
      null,
    );
  });

  it("fills AGENT.md from a template and honors given fields", async () => {
    const { service, administration } = fixture();
    await service.create("u", { ...creation, templateId: "t1" });
    expect(administration.create).toHaveBeenLastCalledWith(
      "u",
      expect.objectContaining({
        documents: { soul: "", instructions: "From template" },
      }),
      null,
    );
    await service.create("u", {
      ...creation,
      templateId: "t1",
      agentInstructions: "Own",
      soul: "Soul",
      color: PERSON_COLORS[0],
      departmentIds: ["d1"],
      reasoning: "high",
      isLearningEnabled: false,
    });
    expect(administration.create).toHaveBeenLastCalledWith(
      "u",
      expect.objectContaining({
        departments: ["d1"],
        documents: { soul: "Soul", instructions: "Own" },
      }),
      null,
    );
  });

  it("refuses an unknown template", async () => {
    await expect(
      fixture().service.create("u", { ...creation, templateId: "nope" }),
    ).rejects.toBeInstanceOf(AgentEmployeeError);
  });
});

describe("McpAgentService update", () => {
  it("answers a stale revision with the current one", async () => {
    await expect(
      fixture().service.update("u", "a1", { revision: 1, name: "X" }),
    ).rejects.toMatchObject({ code: "conflict", revision: 3 });
  });

  it("changes only the activation through setActive", async () => {
    const { service, administration } = fixture();
    await service.update("u", "a1", { revision: 3, isActive: false });
    await service.update("u", "a1", {
      revision: 3,
      isActive: true,
      costLimitUsdPerMonth: 5,
    });
    expect(administration.setActive).toHaveBeenCalledTimes(2);
    expect(administration.update).not.toHaveBeenCalled();
  });

  it("merges the named fields over the stored panel", async () => {
    const { service, administration } = fixture();
    const request: McpAgentUpdateRequest = {
      revision: 3,
      name: "New",
      username: "newbie",
      position: "Lead",
      color: PERSON_COLORS[0],
      model: { connectionId: "c2", modelId: "m2" },
      reasoning: null,
      access: "yolo",
      roleId: "manager",
      departmentIds: [],
      soul: "s",
      agentInstructions: "i",
      memory: "mem",
      isLearningEnabled: false,
      isActive: false,
    };
    await service.update("u", "a1", request);
    expect(changeOf(administration.update)).toMatchObject({
      revision: 3,
      isActive: false,
      input: {
        displayName: "New",
        settings: {
          connectionId: "c2",
          reasoningEffort: null,
          access: "yolo",
        },
      },
    });
  });

  it("keeps stored values for absent fields", async () => {
    const { service, administration } = fixture();
    await service.update("u", "a1", { revision: 3, memory: "only memory" });
    const change = changeOf(administration.update);
    expect(change).toMatchObject({
      input: { displayName: "Ada Byron", position: "Coder" },
    });
    expect(change).not.toHaveProperty("isActive");
  });

  it("turns a store conflict into the current revision", async () => {
    const update = vi.fn(async () => {
      throw new AgentEmployeeError("conflict");
    });
    await expect(
      fixture({ update }).service.update("u", "a1", { revision: 3, name: "X" }),
    ).rejects.toMatchObject({ code: "conflict", revision: 3 });
  });

  it("rethrows other failures unchanged", async () => {
    const busy = vi.fn(async () => {
      throw new AgentEmployeeError("busy");
    });
    await expect(
      fixture({ update: busy }).service.update("u", "a1", {
        revision: 3,
        name: "X",
      }),
    ).rejects.toMatchObject({ code: "busy" });
    const broken = vi.fn(async () => {
      throw new Error("db down");
    });
    await expect(
      fixture({ update: broken }).service.update("u", "a1", {
        revision: 3,
        name: "X",
      }),
    ).rejects.toThrow("db down");
  });
});

describe("McpAgentService images, removal and memory", () => {
  it("sets and removes the image", async () => {
    const { service, administration } = fixture();
    await service.setImage("u", "a1", stub({ mimeType: "image/png" }));
    await service.removeImage("u", "a1");
    expect(administration.setAvatar).toHaveBeenCalled();
    expect(administration.removeAvatar).toHaveBeenCalledWith("u", "a1");
  });

  it("asks before removing and reports a running blocker", async () => {
    const { service } = fixture();
    await expect(
      service.remove("u", "a1", { revision: 3 }),
    ).resolves.toMatchObject({
      confirmationRequired: true,
      canRemove: true,
      blocker: null,
    });
    const running = fixture({
      removalScope: async () => ({
        agent: agent(),
        usages: {
          chatLists: 0,
          groups: [],
          ticketCount: 0,
          tickets: [],
          projects: [],
          plans: [],
        },
        isRunning: true,
      }),
    });
    await expect(
      running.service.remove("u", "a1", { revision: 3, confirmed: false }),
    ).resolves.toMatchObject({ canRemove: false, blocker: "running" });
  });

  it("refuses a stale revision and removes after confirmation", async () => {
    const { service, administration } = fixture();
    await expect(
      service.remove("u", "a1", { revision: 1 }),
    ).rejects.toMatchObject({
      code: "conflict",
      revision: 3,
    });
    await expect(
      service.remove("u", "a1", { revision: 3, confirmed: true }),
    ).resolves.toEqual({ removed: true });
    expect(administration.remove).toHaveBeenCalledWith("u", "a1", 3);
  });

  it("lists versions and restores one", async () => {
    const { service, administration } = fixture();
    expect((await service.memoryVersions("u", "a1")).versions[0]?.words).toBe(
      2,
    );
    await service.restoreMemory(
      "u",
      { id: "a1", versionId: "v" },
      { revision: 3 },
    );
    expect(administration.restoreMemory).toHaveBeenCalledWith("u", "a1", {
      id: "v",
      expectedRevision: 3,
    });
  });
});

describe("McpAgentService archive and activity", () => {
  it("searches the archive by every term", async () => {
    const { service } = fixture();
    expect((await service.archive("u", "a1", {})).entries).toHaveLength(2);
    const found = await service.archive("u", "a1", { text: "BETA  second" });
    expect(found.entries.map((entry) => entry.id)).toEqual(["2"]);
    expect(found.nextCursor).toBeNull();
  });

  it("pages the activity", async () => {
    const { service } = fixture();
    const first = await service.activity("u", "a1", {});
    expect(first.activity).toHaveLength(25);
    expect(first.nextCursor).toBe("25");
    const second = await service.activity("u", "a1", { cursor: "25" });
    expect(second.activity).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
  });
});
