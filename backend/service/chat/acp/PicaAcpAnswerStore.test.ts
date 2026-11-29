import { expect, it, vi } from "vitest";

import { PicaAcpAnswerStore } from "./PicaAcpAnswerStore";

import type { PicaAcpAnswerStoreInput } from "./PicaAcpAnswerStore";
import type { Mock } from "vitest";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function storeOf(liveAnswer?: { complete: (turn: number) => unknown }): {
  append: Mock<() => Promise<{ id: string }>>;
  calls: string[];
  claim: Mock<() => Promise<void>>;
  record: Mock<() => Promise<void>>;
  settle: Mock<() => Promise<void>>;
  store: PicaAcpAnswerStore;
  update: Mock<() => Promise<void>>;
} {
  const calls: string[] = [];
  const append = vi.fn(async () => {
    calls.push("append");
    return { id: "m1" };
  });
  const update = vi.fn(async () => undefined);
  const record = vi.fn(async () => {
    calls.push("record");
  });
  const settle = vi.fn(async () => {
    calls.push("settle");
  });
  const claim = vi.fn(async () => {
    calls.push("claim");
  });
  const store = new PicaAcpAnswerStore(
    doubleOf<PicaAcpAnswerStoreInput>({
      dependencies: {
        messages: { append },
        steers: { update },
        ...(liveAnswer ? { liveAnswer } : {}),
      },
      userId: "u1",
      sessionId: "s1",
      journal: { record },
      answers: { settle, claim },
    }),
  );
  return { append, calls, claim, record, settle, store, update };
}

it("stores an answer, links its files and journals it", async () => {
  const { append, calls, claim, record, settle, store } = storeOf();

  await expect(store.store(2, " hello ")).resolves.toBe("m1");

  expect(settle).toHaveBeenCalledWith(2);
  expect(append).toHaveBeenCalledWith("u1", "s1", {
    role: "assistant",
    content: "hello",
  });
  expect(claim).toHaveBeenCalledWith(2, "m1");
  expect(record).toHaveBeenCalledWith({
    kind: "answer",
    turn: 2,
    messageId: "m1",
  });
  expect(calls).toEqual(["settle", "append", "claim", "record"]);
});

it("keeps the live answer and the stop mark", async () => {
  const complete = vi.fn(() => ({ id: "live" }));
  const { append, record, store } = storeOf({ complete });

  await store.store(1, "text", { isStopped: true });

  expect(complete).toHaveBeenCalledWith(1);
  expect(append).toHaveBeenCalledWith("u1", "s1", {
    role: "assistant",
    content: "text",
    isStopped: true,
    agentAnswer: { id: "live" },
  });
  expect(record).toHaveBeenCalledWith({
    kind: "answer",
    turn: 1,
    messageId: "m1",
    isStopped: true,
  });
});

it("omits a live answer that the sink does not know", async () => {
  const { append, store } = storeOf({ complete: () => undefined });

  await store.store(1, "text");

  expect(append).toHaveBeenCalledWith("u1", "s1", {
    role: "assistant",
    content: "text",
  });
});

it("records the status of a steer", async () => {
  const { record, store, update } = storeOf();

  await store.steer("m9", "delivered");

  expect(update).toHaveBeenCalledWith("m9", "delivered");
  expect(record).toHaveBeenCalledWith({
    kind: "steer",
    messageId: "m9",
    status: "delivered",
  });
});
