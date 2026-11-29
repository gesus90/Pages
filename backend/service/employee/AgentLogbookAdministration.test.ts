import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import { AgentLogbookAdministration } from "./AgentLogbookAdministration";
import type { AgentChatSessionViewer } from "./AgentChatSessionService";

/** A partial double of a collaborator, typed as the collaborator. */
function double<T>(partial: object): T {
  return partial as T;
}

const admin = double<AgentChatSessionViewer>({
  isAdministrator: true,
  user: { id: "adm" },
});
const person = double<AgentChatSessionViewer>({
  isAdministrator: false,
  user: { id: "p" },
});

function entry(id: string, kind: "direct" | "group", sourceId: string): object {
  return {
    id,
    kind: "note",
    text: `t-${id}`,
    topic: "topic",
    createdAt: "at",
    source: { kind, id: sourceId, name: `n-${sourceId}` },
    participants: [],
    origin: "chat",
  };
}

const models = [
  { connectionId: "c1", model: "m1", name: "Model One" },
  { name: "No connection", model: "m2" },
];

function setup(
  options: {
    agent?: object | null;
    settings?: object | null;
    stored?: object[];
    instance?: object | null;
    isSaved?: boolean;
    member?: boolean;
    memberOf?: string[];
  } = {},
): {
  service: AgentLogbookAdministration;
  logbook: Record<string, ReturnType<typeof vi.fn>>;
  trim: ReturnType<typeof vi.fn>;
  isMember: ReturnType<typeof vi.fn>;
} {
  const logbook = {
    settings: vi.fn(async () =>
      options.settings === undefined
        ? { limit: 200, quietMinutes: 5, connectionId: null, model: null }
        : options.settings,
    ),
    count: vi.fn(async () => 50),
    find: vi.fn(async () => options.stored ?? []),
    byIds: vi.fn(async () => options.stored ?? []),
    remove: vi.fn(async () => 2),
    saveSettings: vi.fn(async () => options.isSaved ?? true),
  };
  const trim = vi.fn(async () => undefined);
  const isMember = vi.fn(async (conversationId: string) =>
    options.memberOf
      ? options.memberOf.includes(conversationId)
      : (options.member ?? true),
  );
  const service = new AgentLogbookAdministration({
    store: double({ logbook: () => logbook }),
    users: double({
      findById: async () =>
        options.agent === undefined
          ? { displayName: "Agent", isAgent: true }
          : options.agent,
    }),
    logbook: double({ trim }),
    isMember,
    models: async () => models as never,
    instanceModel: async () =>
      options.instance === undefined ? null : (options.instance as never),
  });
  return { service, logbook, trim, isMember };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "none";
  } catch (error) {
    return error instanceof AgentEmployeeError ? error.code : "other";
  }
}

it("reads the overview for an administrator", async () => {
  const { service } = setup({
    stored: [entry("1", "direct", "x"), entry("2", "direct", "x")],
    settings: { limit: 40, quietMinutes: 5, connectionId: "c1", model: "m1" },
    instance: { connectionId: "c1", model: "m1" },
  });

  const overview = await service.overview(admin, "a");

  expect(overview).toMatchObject({
    agentName: "Agent",
    count: 50,
    fillPercent: 100,
    settings: { limit: 40, model: { connectionId: "c1", model: "m1" } },
    instanceModel: { label: "Model One" },
    models: [{ connectionId: "c1", model: "m1", label: "Model One" }],
    canChangeSettings: true,
  });
  expect(overview.entries).toHaveLength(2);
  expect(overview.chats).toHaveLength(1);
});

it("labels an instance model by its name when no choice matches", async () => {
  const { service } = setup({ instance: { connectionId: "c9", model: "m9" } });

  const overview = await service.overview(admin, "a");

  expect(overview.instanceModel).toMatchObject({ label: "m9" });
  expect(overview.settings.model).toBeNull();
  expect(overview.fillPercent).toBe(25);
});

it("labels an instance model without a matching model name", async () => {
  const { service } = setup({
    instance: { connectionId: "c1", model: "other" },
  });

  expect((await service.overview(person, "a")).instanceModel).toMatchObject({
    label: "other",
  });
});

it("shows a person only the chats they take part in", async () => {
  const { service, isMember } = setup({
    stored: [
      entry("1", "direct", "p"),
      entry("2", "direct", "other"),
      entry("3", "group", "g1"),
      entry("4", "group", "g1"),
    ],
  });

  const overview = await service.overview(person, "a");

  expect(overview.entries.map((view) => view.id)).toEqual(["1", "3", "4"]);
  expect(isMember).toHaveBeenCalledTimes(1);
  expect(overview.canChangeSettings).toBe(false);
  expect(overview.models).toEqual([]);
});

it("hides groups the person is no member of", async () => {
  const { service } = setup({
    stored: [entry("3", "group", "g1")],
    member: false,
  });

  expect((await service.overview(person, "a")).entries).toEqual([]);
});

it("keeps the entries of the member groups only", async () => {
  const { service } = setup({
    stored: [
      entry("1", "group", "g1"),
      entry("2", "group", "g2"),
      entry("3", "direct", "p"),
    ],
    memberOf: ["g2"],
  });

  const overview = await service.overview(person, "a");

  expect(overview.entries.map((view) => view.id)).toEqual(["2", "3"]);
});

it("refuses an overview without agent or settings", async () => {
  expect(await code(setup({ agent: null }).service.overview(admin, "a"))).toBe(
    "notFound",
  );
  expect(
    await code(
      setup({ agent: { isAgent: false } }).service.overview(admin, "a"),
    ),
  ).toBe("notFound");
  expect(
    await code(setup({ settings: null }).service.overview(admin, "a")),
  ).toBe("notFound");
});

const form = {
  limit: "100",
  quietMinutes: "10",
  modelConnectionId: "",
  model: "",
};

it("saves settings without a model and trims the logbook", async () => {
  const { service, logbook, trim } = setup();

  await service.saveSettings(admin, "a", form);

  expect(logbook.saveSettings).toHaveBeenCalledWith("a", {
    limit: 100,
    quietMinutes: 10,
    model: null,
  });
  expect(trim).toHaveBeenCalledWith("a");
});

it("saves settings with an allowed model", async () => {
  const { service, logbook } = setup();

  await service.saveSettings(admin, "a", {
    ...form,
    modelConnectionId: "c1",
    model: "m1",
  });

  expect(logbook.saveSettings).toHaveBeenCalledWith("a", {
    limit: 100,
    quietMinutes: 10,
    model: { connectionId: "c1", model: "m1" },
  });
});

it("refuses settings that are not allowed", async () => {
  const { service } = setup();

  expect(await code(service.saveSettings(person, "a", form))).toBe("forbidden");
  expect(
    await code(setup({ agent: null }).service.saveSettings(admin, "a", form)),
  ).toBe("notFound");
  expect(
    await code(service.saveSettings(admin, "a", { ...form, limit: "x" })),
  ).toBe("invalidInput");
  expect(
    await code(service.saveSettings(admin, "a", { ...form, model: "m1" })),
  ).toBe("invalidInput");
  expect(
    await code(
      service.saveSettings(admin, "a", {
        ...form,
        modelConnectionId: "c1",
        model: "zz",
      }),
    ),
  ).toBe("invalidInput");
  expect(
    await code(
      setup({ isSaved: false }).service.saveSettings(admin, "a", form),
    ),
  ).toBe("notFound");
});

it("removes the entries the viewer sees", async () => {
  const { service, logbook } = setup({
    stored: [entry("1", "direct", "p"), entry("2", "direct", "other")],
  });

  expect(await service.remove(person, "a", ["1", "2"])).toBe(2);
  expect(logbook.remove).toHaveBeenCalledWith("a", ["1"]);
});

it("refuses a malformed removal", async () => {
  const { service } = setup();

  expect(await code(service.remove(admin, "a", []))).toBe("invalidInput");
  expect(await code(service.remove(admin, "a", "1"))).toBe("invalidInput");
  expect(
    await code(setup({ agent: null }).service.remove(admin, "a", ["1"])),
  ).toBe("notFound");
});
