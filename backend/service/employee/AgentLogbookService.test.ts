import { expect, it, vi } from "vitest";

import { AgentLogbookService, logbookChatLabel } from "./AgentLogbookService";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

const group = { kind: "group", id: "g", name: "Team" } as const;
const direct = { kind: "direct", id: "p", name: "Ada" } as const;
const now = new Date("2026-01-01T12:00:00.000Z");

interface Options {
  settings?: { limit: number; compactionAt: string | null } | null;
  known?: { text: string }[];
  isConfidential?: boolean;
  count?: number;
  compaction?: ((agentId: string) => Promise<unknown>) | null;
  employee?: unknown;
  session?: unknown;
  newest?: number;
  seen?: number;
  news?: { count: number; topics: string[] };
  found?: unknown[];
}

type Doubles = Record<string, ReturnType<typeof vi.fn>>;

interface Built {
  service: AgentLogbookService;
  store: never;
  logbook: Doubles;
  chats: Doubles;
  logbookSessions: Doubles;
}

function build(options: Options = {}): Built {
  const settings =
    options.settings === undefined
      ? { limit: 100, compactionAt: null }
      : options.settings;
  const logbook = {
    settings: vi.fn(async () => settings),
    participantNames: vi.fn(async () =>
      Array.from({ length: 15 }, (_, index) => `n${String(index)}`),
    ),
    ofChat: vi.fn(async () => options.known ?? []),
    append: vi.fn(async () => undefined),
    trimToLimit: vi.fn(async () => 3),
    count: vi.fn(async () => options.count ?? 1),
    saveCompactionAt: vi.fn(async () => undefined),
    newestSequence: vi.fn(async () => options.newest ?? 5),
    newSince: vi.fn(async () => options.news ?? { count: 0, topics: [] }),
    find: vi.fn(async () => options.found ?? []),
  };
  const chats = {
    isConfidential: vi.fn(async () => options.isConfidential ?? false),
    isConfidentialConversation: vi.fn(
      async () => options.isConfidential ?? false,
    ),
  };
  const logbookSessions = {
    seen: vi.fn(async () => options.seen ?? 0),
    saveSeen: vi.fn(async () => undefined),
  };
  const session =
    options.session === undefined
      ? { kind: "group", chatId: "g", chatName: "Team" }
      : options.session;
  const store = {
    logbook: () => logbook,
    logbookSessions: () => logbookSessions,
    chatSessions: () => ({ find: vi.fn(async () => session) }),
    chats: () => chats,
    employees: () => ({
      find: async () =>
        options.employee === undefined
          ? {
              isLearningEnabled: true,
              dreamSchedule: { isOnFullLogbook: true },
            }
          : options.employee,
    }),
  };
  let id = 0;
  const service = new AgentLogbookService({
    store: store as never,
    compaction: options.compaction === undefined ? null : options.compaction,
    now: () => now,
    createId: () => `id${String(++id)}`,
  });
  return {
    service,
    store: doubleOf<never>(store),
    logbook,
    chats,
    logbookSessions,
  };
}

it("labels chats", () => {
  expect(logbookChatLabel(group)).toBe("Gruppe „Team“");
  expect(logbookChatLabel(direct)).toBe("Direkt · Ada");
});

it("refuses confidential chats of both kinds", async () => {
  const { service, chats } = build({ isConfidential: true });

  expect(await service.record("a", direct, [], "agent")).toEqual({
    saved: 0,
    isConfidential: true,
  });
  await service.record("a", group, [], "agent");
  expect(chats.isConfidential).toHaveBeenCalledOnce();
  expect(chats.isConfidentialConversation).toHaveBeenCalledOnce();
});

it("writes nothing without settings", async () => {
  expect(
    await build({ settings: null }).service.record("a", group, [], "agent"),
  ).toEqual({ saved: 0, isConfidential: false });
});

it("writes entries, leaving out repeats and empty texts", async () => {
  const { service, logbook } = build({ known: [{ text: "Known  text" }] });
  const long = "x".repeat(600);

  const result = await service.record(
    "a",
    group,
    [
      { kind: "fact", text: "known text" },
      { kind: "fact", text: "   " },
      { kind: "note", text: "Fresh. More", topic: "  " },
      { kind: "note", text: "fresh. more" },
      { kind: "open", text: long, topic: "t".repeat(60) },
      { kind: "open", text: "Other", topic: "Given" },
    ],
    "agent",
  );

  expect(result).toEqual({ saved: 3, isConfidential: false });
  const rows = logbook.append.mock.calls as unknown as [
    Record<string, unknown>,
  ][];
  expect(rows[0]?.[0]).toMatchObject({
    id: "id1",
    topic: "Fresh",
    createdAt: now.toISOString(),
  });
  expect(String(rows[0]?.[0]["participants"]).split(",")).toHaveLength(12);
  expect(String(rows[1]?.[0]["text"])).toHaveLength(500);
  expect(String(rows[1]?.[0]["topic"])).toHaveLength(40);
  expect(rows[2]?.[0]).toMatchObject({ topic: "Given" });
  expect(logbook.trimToLimit).toHaveBeenCalledWith("a", 100);
});

it("uses random IDs and the clock by default", async () => {
  const service = new AgentLogbookService({
    store: build().store,
    compaction: null,
  });

  expect(
    await service.record("a", group, [{ kind: "fact", text: "x" }], "agent"),
  ).toMatchObject({
    saved: 1,
  });
});

it("writes nothing new for only repeats and skips the limit", async () => {
  const { service, logbook } = build({ known: [{ text: "same" }] });

  await service.record("a", group, [{ kind: "fact", text: "same" }], "agent");

  expect(logbook.trimToLimit).not.toHaveBeenCalled();
});

it("trims to the limit", async () => {
  expect(await build().service.trim("a")).toBe(3);
  expect(await build({ settings: null }).service.trim("a")).toBe(0);
});

it("asks for the compaction of a full Lagebuch once", async () => {
  const compaction = vi.fn(async () => undefined);
  const { service, logbook } = build({ count: 90, compaction });

  await service.record("a", group, [{ kind: "fact", text: "x" }], "agent");

  expect(compaction).toHaveBeenCalledWith("a");
  expect(logbook.saveCompactionAt).toHaveBeenCalledWith("a", now.toISOString());
});

it("logs a failing compaction", async () => {
  const compaction = vi.fn(async () => {
    throw new Error("dream");
  });
  const { service } = build({ count: 90, compaction });

  await service.record("a", group, [{ kind: "fact", text: "x" }], "agent");
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(mocks.logged).toHaveBeenCalledOnce();
});

it("does not ask for the compaction when it is not due", async () => {
  const compaction = vi.fn(async () => undefined);
  const draft = [{ kind: "fact", text: "x" }] as const;
  const recent = new Date(now.getTime() - 60_000).toISOString();
  const old = new Date(now.getTime() - 3 * 3_600_000).toISOString();
  const cases: Options[] = [
    { count: 10, compaction },
    { count: 90, compaction: null },
    { count: 90, compaction, employee: null },
    { count: 90, compaction, employee: { isLearningEnabled: false } },
    {
      count: 90,
      compaction,
      employee: {
        isLearningEnabled: true,
        dreamSchedule: { isOnFullLogbook: false },
      },
    },
    { count: 90, compaction, settings: { limit: 100, compactionAt: recent } },
  ];

  for (const options of cases)
    await build(options).service.record("a", group, draft, "agent");
  expect(compaction).not.toHaveBeenCalled();

  await build({
    count: 90,
    compaction,
    settings: { limit: 100, compactionAt: old },
  }).service.record("a", group, draft, "agent");
  expect(compaction).toHaveBeenCalledOnce();
});

it("does not ask for the compaction when the settings vanish", async () => {
  const compaction = vi.fn(async () => undefined);
  const built = build({ count: 90, compaction });
  built.logbook.settings
    .mockResolvedValueOnce({ limit: 100, compactionAt: null })
    .mockResolvedValueOnce(null);

  await built.service.record(
    "a",
    group,
    [{ kind: "fact", text: "x" }],
    "agent",
  );

  expect(compaction).not.toHaveBeenCalled();
});

it("gives no hint without a session, news or entries", async () => {
  expect(
    await build({ session: null }).service.hint({
      agentId: "a",
      sessionId: "s",
    }),
  ).toEqual({ line: null, newest: 5 });
  expect(
    await build({ newest: 3, seen: 3 }).service.hint({
      agentId: "a",
      sessionId: "s",
    }),
  ).toEqual({ line: null, newest: 3 });
  expect(await build().service.hint({ agentId: "a", sessionId: "s" })).toEqual({
    line: null,
    newest: 5,
  });
});

it("words the hint line", async () => {
  const one = build({ news: { count: 1, topics: ["A"] } });
  const many = build({ news: { count: 5, topics: ["A", "A", "B"] } });

  expect((await one.service.hint({ agentId: "a", sessionId: "s" })).line).toBe(
    "Lagebuch: 1 neuer Eintrag (A)",
  );
  expect((await many.service.hint({ agentId: "a", sessionId: "s" })).line).toBe(
    "Lagebuch: 5 neue Einträge (A, B, …)",
  );
});

it("marks sessions as seen", async () => {
  const { service, logbookSessions } = build();

  await service.markSeen("s", 0);
  await service.markSeen("s", 7);

  expect(logbookSessions.saveSeen).toHaveBeenCalledExactlyOnceWith("s", 7);
});

const session = { agentId: "a", sessionId: "s" };

it("remembers through the tool", async () => {
  const { service } = build();

  expect(
    await service.tools(session).remember({ art: "Fakt", text: "Hello" }),
  ).toEqual({ gespeichert: true, art: "Fakt", chat: "Gruppe „Team“" });
});

it("explains why remembering failed", async () => {
  const remember = (built: Built, input: unknown): Promise<unknown> =>
    built.service.tools(session).remember(input);

  expect(await remember(build(), { art: "x", text: "t" })).toMatchObject({
    gespeichert: false,
  });
  expect(await remember(build(), "bad")).toMatchObject({ gespeichert: false });
  expect(
    JSON.stringify(
      await remember(build({ session: null }), { art: "fakt", text: "t" }),
    ),
  ).toContain("keinem Chat");
  expect(
    JSON.stringify(
      await remember(build({ isConfidential: true }), {
        art: "fakt",
        text: "t",
      }),
    ),
  ).toContain("vertraulich");
  expect(
    JSON.stringify(
      await remember(build({ known: [{ text: "t" }] }), {
        art: "fakt",
        text: "t",
      }),
    ),
  ).toContain("gleicher Eintrag");
});

it("searches and reads entries", async () => {
  const entry = {
    createdAt: "2026-01-01T10:30:00Z",
    source: group,
    kind: "decision",
    text: "Text",
    participants: ["Ada"],
    origin: "agent",
  };
  const summary = { ...entry, origin: "summary", source: direct };
  const { service, logbook } = build({ found: [entry, summary] });
  const tools = service.tools(session);

  const found = (await tools.search({ text: "a b" })) as {
    eintraege: Record<string, unknown>[];
  };
  expect(found.eintraege[0]).toMatchObject({
    zeit: "2026-01-01 10:30",
    von: "Agent",
    art: "Entscheidung",
  });
  expect(found.eintraege[1]).toMatchObject({
    von: "Hintergrund-Zusammenfassung",
  });
  expect(logbook.find).toHaveBeenLastCalledWith("a", {
    words: ["a", "b"],
    chat: null,
    limit: 10,
  });

  await tools.read({ chat: "g", thema: "t" });
  expect(logbook.find).toHaveBeenLastCalledWith("a", {
    words: ["t"],
    chat: "g",
    limit: 20,
  });
  await tools.read({ chat: "" });
  expect(logbook.find).toHaveBeenLastCalledWith("a", {
    words: [],
    chat: null,
    limit: 20,
  });
  await tools.read({});
  expect(logbook.find).toHaveBeenLastCalledWith("a", {
    words: [],
    chat: null,
    limit: 20,
  });
});

it("answers invalid searches and empty results", async () => {
  const tools = build().service.tools(session);

  expect(await tools.search({})).toMatchObject({ eintraege: [] });
  expect(await tools.read({ chat: 3 })).toMatchObject({
    hinweis: "chat und thema sind Texte.",
  });
  expect(await tools.search({ text: "x" })).toEqual({
    eintraege: [],
    hinweis: "Keine passenden Einträge im Lagebuch.",
  });
});
