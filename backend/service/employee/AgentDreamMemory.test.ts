import { expect, it, vi } from "vitest";

import { takeIntoMemory } from "./AgentDreamMemory";

import type { StoredAgentLogbookEntry } from "@/backend/database/repositories/employee/AgentLogbookRepository";
import type { AgentDreamTopic } from "./AgentLearningPrompt";
import type { AgentMemoryDocument } from "./AgentMemoryDocument";

function logbook(
  kind: "direct" | "group",
  id: string,
  name: string,
  text = "text",
): StoredAgentLogbookEntry {
  return {
    text,
    source: { kind, id, name },
  } as unknown as StoredAgentLogbookEntry;
}

function topic(
  title: string,
  entries: number[],
  isDone = false,
): AgentDreamTopic {
  return {
    title,
    about: "a",
    status: "s",
    nextStep: "n",
    tickets: [],
    wikiPages: [],
    isDone,
    entries,
  };
}

const person = { kind: "person", personId: "p1" } as const;

function memoryEntry(
  title: string,
  chat: AgentMemoryDocument["entries"][number]["source"]["chat"],
): AgentMemoryDocument["entries"][number] {
  return {
    title,
    text: title,
    date: null,
    source: { chat, tickets: [], wikiPages: [] },
  };
}

it("takes sourced topics into the memory and names the log", async () => {
  let result: AgentMemoryDocument | null = null;
  const updateMemory = vi.fn(
    async (
      id: string,
      change: (current: AgentMemoryDocument) => {
        document: AgentMemoryDocument;
      },
    ) => {
      result = change({
        preamble: "pre",
        entries: [
          memoryEntry("Existing", person),
          memoryEntry("Finished", person),
          memoryEntry("Group", { kind: "conversation", conversationId: "g1" }),
        ],
      }).document;
      return 3;
    },
  );

  const outcome = await takeIntoMemory(
    { updateMemory },
    {
      agentId: "a1",
      today: "2026-03-03",
      logbook: [
        logbook("direct", "p1", "Olaf"),
        logbook("group", "g1", "Team", "x".repeat(100)),
      ],
      answer: {
        topics: [
          topic("existing", [1]),
          topic("Fresh", [9, 2]),
          topic("Finished", [1], true),
          topic("Orphan", [7]),
          topic("Nothing finished", [1], true),
        ],
        discarded: [2, 2, 5],
      },
    },
  );

  expect(outcome.archived).toBe(3);
  expect(outcome.log).toEqual([
    { kind: "memoryTaken", text: "existing" },
    { kind: "memoryTaken", text: "Fresh" },
    { kind: "memoryDropped", text: "Finished (erledigt)" },
    { kind: "memoryDropped", text: "Nothing finished (erledigt)" },
    {
      kind: "memoryDropped",
      text: `${"x".repeat(90)} (erledigt oder veraltet)`,
    },
  ]);
  const titles = (result as AgentMemoryDocument | null)?.entries.map(
    (item) => item.title,
  );
  expect(titles).toEqual(["existing", "Group", "Fresh"]);
});

it("keeps the memory untouched without sourced topics", async () => {
  const updateMemory = vi.fn();

  const outcome = await takeIntoMemory(
    { updateMemory },
    {
      agentId: "a1",
      today: "d",
      logbook: [],
      answer: { topics: [topic("T", [1])], discarded: [] },
    },
  );

  expect(updateMemory).not.toHaveBeenCalled();
  expect(outcome).toEqual({ log: [], archived: 0 });
});

it("counts nothing archived when the memory reports none", async () => {
  const updateMemory = vi.fn().mockResolvedValue(undefined);

  const outcome = await takeIntoMemory(
    { updateMemory },
    {
      agentId: "a1",
      today: "d",
      logbook: [logbook("direct", "p1", "Olaf")],
      answer: { topics: [topic("T", [1])], discarded: [] },
    },
  );

  expect(outcome.archived).toBe(0);
});
