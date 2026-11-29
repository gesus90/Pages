import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import { AgentMemoryService } from "./AgentMemoryService";

import type { EmployeeStore } from "@/backend/database/repositories/employee/EmployeeStore";
import type { AgentMemorySharing } from "./AgentMemorySharing";

interface FakeEmployee {
  memory: string;
  dream: string;
  memoryCharacters: number;
  dreamCharacters: number;
}

interface Fake {
  service: AgentMemoryService;
  store: EmployeeStore;
  employee: FakeEmployee | undefined;
  archive: { id: string; title: string; content: string; createdAt: string }[];
  added: unknown[][];
  versions: { reason: string; archive: string; createdBy: string | null }[];
  touch: ReturnType<typeof vi.fn>;
  findVersion: ReturnType<typeof vi.fn>;
  searchAny: ReturnType<typeof vi.fn>;
}

function setup(
  employee: Partial<FakeEmployee> | null = {},
  sharing: AgentMemorySharing | null = null,
): Fake {
  const state: Fake = {
    employee:
      employee === null
        ? undefined
        : {
            memory: "",
            dream: "",
            memoryCharacters: 10_000,
            dreamCharacters: 10_000,
            ...employee,
          },
    archive: [],
    added: [],
    versions: [],
    touch: vi.fn(async () => true),
    findVersion: vi.fn(),
    searchAny: vi.fn(async () => []),
  } as unknown as Fake;
  const store = {
    employees: () => ({
      find: async () => state.employee,
      saveMemory: async (id: string, text: string) => {
        if (state.employee) state.employee.memory = text;
      },
      saveDream: async (id: string, text: string) => {
        if (state.employee) state.employee.dream = text;
      },
      touch: state.touch,
    }),
    memory: () => ({
      archive: async () => state.archive,
      versions: async () => [{ id: "v" }],
      findVersion: state.findVersion,
      add: async (id: string, entries: unknown[]) => {
        state.added.push(entries);
      },
      clear: async () => {
        state.archive = [];
      },
      trim: async () => undefined,
      addVersion: async (version: Fake["versions"][number]) => {
        state.versions.push(version);
      },
      pruneVersions: async () => undefined,
      searchAny: state.searchAny,
    }),
    transaction: async (run: (inner: unknown) => unknown) => run(store),
  } as unknown as EmployeeStore;
  state.store = store;
  state.service = new AgentMemoryService(store, sharing);
  return state;
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof AgentEmployeeError ? error.code : "other";
  }
  return undefined;
}

it("reads archive and versions", async () => {
  const fake = setup();

  expect(await fake.service.details("a")).toEqual({
    archive: [],
    versions: [{ id: "v" }],
  });
});

it("edits memory and dream and strips credentials", async () => {
  const fake = setup({ memory: "old" });
  const edit = (file: "memory" | "dream", text: string): Promise<void> =>
    fake.service.edit(fake.store, {
      agentId: "a",
      file,
      text,
      actorId: "u",
    });

  await edit("memory", " new github_pat_AAAAAAAAAAAAAAAAAAAAAAAA ");
  await edit("dream", "dream");
  await edit("dream", "dream");

  expect(fake.employee?.memory).toBe("new [redacted]");
  expect(fake.employee?.dream).toBe("dream");
  expect(fake.versions.map((version) => version.reason)).toEqual([
    "edit",
    "edit",
  ]);
  await edit("memory", "new [redacted]");
  expect(fake.versions).toHaveLength(2);
});

it("refuses an edit of an unknown agent or beyond the limit", async () => {
  const gone = setup(null);
  const small = setup({ memoryCharacters: 2, dreamCharacters: 2 });
  const edit = (fake: Fake, file: "memory" | "dream"): Promise<void> =>
    fake.service.edit(fake.store, {
      agentId: "a",
      file,
      text: "abc",
      actorId: "u",
    });

  expect(await codeOf(edit(gone, "memory"))).toBe("notFound");
  expect(await codeOf(edit(small, "memory"))).toBe("invalidInput");
  expect(await codeOf(edit(small, "dream"))).toBe("invalidInput");
});

it("resets either file", async () => {
  const fake = setup({ memory: "m", dream: "d" });

  await fake.service.reset("a", "memory", "u");
  await fake.service.reset("a", "dream", "u");

  expect(fake.employee).toMatchObject({ memory: "", dream: "" });
  expect(fake.versions.map((version) => version.reason)).toEqual([
    "reset",
    "reset",
  ]);
  fake.touch.mockResolvedValueOnce(false);
  expect(await codeOf(fake.service.reset("a", "memory", "u"))).toBe("notFound");
});

it("records the first version and refuses an unknown agent", async () => {
  const fake = setup();
  const gone = setup(null);

  await fake.service.initialize(fake.store, "a", "u");

  expect(fake.versions[0]).toMatchObject({ reason: "initial", createdBy: "u" });
  expect(await codeOf(gone.service.initialize(gone.store, "a", "u"))).toBe(
    "notFound",
  );
});

it("restores a version with its archive snapshot", async () => {
  const fake = setup();
  const snapshot = [
    { id: "1", title: "t", content: "c", createdAt: "x", source: null },
    { id: "2", title: "t", content: "c", createdAt: "x" },
    {
      id: "3",
      title: "t",
      content: "c",
      createdAt: "x",
      source: { chat: null, tickets: ["AB-1"], wikiPages: [] },
    },
    { id: 4, title: "t", content: "c", createdAt: "x" },
    "text",
    null,
  ];
  fake.findVersion.mockResolvedValue({
    memory: "restored",
    dream: "dreamed",
    archive: JSON.stringify(snapshot),
  });

  await fake.service.restore("a", { id: "v", expectedRevision: 3 }, "u");

  expect(fake.touch).toHaveBeenCalledWith("a", 3);
  expect(fake.employee).toMatchObject({ memory: "restored", dream: "dreamed" });
  expect(fake.added[0]).toHaveLength(3);
  expect(fake.versions[0]?.reason).toBe("restore");

  fake.findVersion.mockResolvedValue({
    memory: "",
    dream: "",
    archive: JSON.stringify({}),
  });
  await fake.service.restore("a", { id: "v", expectedRevision: null }, "u");
  expect(fake.added[1]).toEqual([]);
});

it("refuses to restore a missing version or a stale revision", async () => {
  const fake = setup();
  fake.findVersion.mockResolvedValueOnce(undefined);

  expect(
    await codeOf(
      fake.service.restore("a", { id: "v", expectedRevision: 1 }, "u"),
    ),
  ).toBe("notFound");

  fake.findVersion.mockResolvedValueOnce({
    memory: "",
    dream: "",
    archive: "[]",
  });
  fake.touch.mockResolvedValueOnce(false);
  expect(
    await codeOf(
      fake.service.restore("a", { id: "v", expectedRevision: 1 }, "u"),
    ),
  ).toBe("conflict");
});

it("updates memory and archives finished and overflowing topics", async () => {
  const gone = setup(null);
  expect(
    await gone.service.updateMemory("a", (current) => ({
      document: current,
      finished: [],
    })),
  ).toBeNull();

  const quiet = setup({ memory: "## A\n- Datum: 2026-01-01" });
  expect(
    await quiet.service.updateMemory("a", (current) => ({
      document: current,
      finished: [],
    })),
  ).toBe(0);
  expect(quiet.versions).toHaveLength(0);

  const fake = setup({
    memory: "## A\n- Datum: 2026-01-01",
    memoryCharacters: 30,
  });
  const finished = {
    title: "Done",
    text: "## Done",
    source: { chat: null, tickets: [], wikiPages: [] },
    date: null,
  };
  const count = await fake.service.updateMemory("a", (current) => ({
    document: {
      preamble: "",
      entries: [
        ...current.entries,
        { ...finished, title: "B", text: "## B\n- Datum: 2026-02-01 padding" },
      ],
    },
    finished: [finished],
  }));

  expect(count).toBe(2);
  expect(fake.versions[0]?.reason).toBe("update");
  expect(fake.added[0]).toHaveLength(2);
});

it("fits both files to lowered limits", async () => {
  const gone = setup(null);
  await gone.service.fitToLimits("a");
  expect(gone.versions).toHaveLength(0);

  const fits = setup({
    dream: "- Lesson — Beleg: x · Datum: 2026-01-01 · Stärke: 1",
  });
  await fits.service.fitToLimits("a");
  expect(fits.versions).toHaveLength(0);

  const dream = [
    "- Alpha lesson one — Beleg: x · Datum: 2026-01-01 · Stärke: 1",
    "- Beta lesson two — Beleg: y · Datum: 2026-01-02 · Stärke: 5",
  ].join("\n");
  const over = setup({ dream, dreamCharacters: 80 });
  await over.service.fitToLimits("a");

  expect(over.employee?.dream).toContain("Beta lesson two");
  expect(over.employee?.dream).not.toContain("Alpha");
  expect(over.versions.map((version) => version.reason)).toEqual(["dream"]);
});

it("searches the archive without sharing rules", async () => {
  const fake = setup();
  const audience = { agentId: "a", chat: null, people: ["p"] };
  fake.searchAny.mockResolvedValue([
    { id: "1", title: "t", content: "x".repeat(3000), source: null },
    { id: "2", title: "t", content: "c", source: { chat: null } },
  ]);

  expect(await fake.service.search("a", "a", audience)).toEqual([]);
  const found = await fake.service.search("a", "Hello hello world", audience);
  expect(fake.searchAny).toHaveBeenCalledWith("a", ["hello", "world"], 40);
  expect(found.map((match) => match.id)).toEqual(["1"]);
  expect(found[0]?.content).toHaveLength(2000);

  const crowd = await fake.service.search("a", "hello", {
    ...audience,
    people: ["p", "q"],
  });
  expect(crowd).toEqual([]);
});

it("finds related entries through the sharing rules", async () => {
  const filter = vi.fn(async (audience: unknown, items: readonly unknown[]) =>
    items.slice(0, 1),
  );
  const fake = setup({}, { filter } as unknown as AgentMemorySharing);
  fake.searchAny.mockResolvedValue([
    { id: "1", title: "t", content: "c", source: null },
    { id: "2", title: "t", content: "c", source: null },
  ]);

  const related = await fake.service.related(
    "a",
    "Ein kurzer Satz über Planung",
    {
      agentId: "a",
      chat: null,
      people: [],
    },
  );

  expect(fake.searchAny).toHaveBeenCalledWith(
    "a",
    ["planung", "kurzer", "satz", "über"],
    40,
  );
  expect(related).toHaveLength(1);
});

it("saves the dream a run produced", async () => {
  const fake = setup();

  await fake.service.saveDream("a", "- lesson");

  expect(fake.employee?.dream).toBe("- lesson");
  expect(fake.versions[0]?.reason).toBe("dream");
});

it("records a changed memory without archiving and counts the archive words", async () => {
  const fake = setup({ memory: "## A" });
  fake.archive = [
    { id: "1", title: "one two", content: "three", createdAt: "x" },
  ];

  const count = await fake.service.updateMemory("a", () => ({
    document: { preamble: "", entries: [] },
    finished: [],
  }));

  expect(count).toBe(0);
  expect(fake.employee?.memory).toBe("");
  expect(fake.added).toEqual([]);
  expect(fake.versions[0]?.archive).toContain("one two");
});
