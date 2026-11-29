import { describe, expect, it, vi } from "vitest";

import {
  SwarmMemoryInputError,
  answerSwarmMemoryCall,
  withMemoryChanges,
} from "./SwarmMemoryCalls";

import type { SwarmMemory } from "./SwarmMemory";

const entry = { author: "H1", kind: "blocker", revision: 7, text: "t" };

function memory(): SwarmMemory {
  return {
    read: vi.fn().mockResolvedValue({ revision: 2 }),
    publish: vi.fn(),
    changes: vi.fn().mockResolvedValue({ revision: "none" }),
    compact: vi.fn().mockResolvedValue(null),
  } as unknown as SwarmMemory;
}

describe("answerSwarmMemoryCall", () => {
  it("reads with or without parameters", async () => {
    const subject = memory();
    const answer = await answerSwarmMemoryCall(subject, "main", {
      operation: "run.swarm.memory.read",
      parameters: undefined,
    });
    expect(answer.effect).toEqual({ publishedKind: null, revision: 2 });
  });

  it("rejects unknown input", async () => {
    await expect(
      answerSwarmMemoryCall(memory(), "main", {
        operation: "run.swarm.memory.read",
        parameters: { extra: 1 },
      }),
    ).rejects.toBeInstanceOf(SwarmMemoryInputError);
  });

  it("reports a published entry", async () => {
    const subject = memory();
    vi.mocked(subject.publish).mockResolvedValue({
      status: "published",
      entry,
      isRedacted: false,
    } as unknown as Awaited<ReturnType<SwarmMemory["publish"]>>);
    const answer = await answerSwarmMemoryCall(subject, "H1", {
      operation: "run.swarm.memory.publish",
      parameters: { kind: "blocker", text: "t" },
    });
    expect(answer.effect).toEqual({ publishedKind: "blocker", revision: 7 });
  });

  it("reports nothing for a refused publication", async () => {
    const subject = memory();
    vi.mocked(subject.publish).mockResolvedValue({
      status: "refused",
    } as unknown as Awaited<ReturnType<SwarmMemory["publish"]>>);
    const answer = await answerSwarmMemoryCall(subject, "H1", {
      operation: "run.swarm.memory.publish",
      parameters: { kind: "blocker", text: "t" },
    });
    expect(answer.effect).toEqual({ publishedKind: null, revision: null });
  });

  it("answers changes with a non-numeric revision as unknown", async () => {
    const answer = await answerSwarmMemoryCall(memory(), "H1", {
      operation: "run.swarm.memory.changes",
      parameters: { limit: 3 },
    });
    expect(answer.effect.revision).toBeNull();
  });

  it("compacts with defaults for the optional lists", async () => {
    const subject = memory();
    const answer = await answerSwarmMemoryCall(subject, "main", {
      operation: "run.swarm.memory.compact",
      parameters: { expectedVersion: 0, snapshot: "s" },
    });
    expect(subject.compact).toHaveBeenCalledWith("main", {
      expectedVersion: 0,
      snapshot: "s",
      contradictions: [],
      supersede: [],
    });
    expect(answer.effect.revision).toBeNull();
  });

  it("compacts with given lists", async () => {
    const subject = memory();
    await answerSwarmMemoryCall(subject, "main", {
      operation: "run.swarm.memory.compact",
      parameters: {
        expectedVersion: 1,
        snapshot: "s",
        contradictions: ["c"],
        supersede: [1],
      },
    });
    expect(subject.compact).toHaveBeenCalledWith(
      "main",
      expect.objectContaining({ contradictions: ["c"], supersede: [1] }),
    );
  });
});

describe("withMemoryChanges", () => {
  it("returns the answer unchanged without changes", () => {
    expect(withMemoryChanges({ a: 1 }, null)).toEqual({ a: 1 });
  });

  it("adds the changes to an object answer", () => {
    expect(withMemoryChanges({ a: 1 }, [1])).toEqual({
      a: 1,
      memoryChanges: [1],
    });
  });

  it.each([[[1]], ["text"], [null]])("wraps %j", (result) => {
    expect(withMemoryChanges(result, "c")).toEqual({
      result,
      memoryChanges: "c",
    });
  });
});
