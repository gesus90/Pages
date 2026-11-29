import { afterEach, beforeEach, expect, it, vi } from "vitest";

const logs = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => logs);

import { PicaAcpJournal } from "./PicaAcpJournal";

import type { ChatJobEvent } from "@/definition/ChatJob";
import type { Mock } from "vitest";

type Append = (
  jobId: string,
  sequence: number,
  event: ChatJobEvent,
) => Promise<void>;

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

beforeEach(() => {
  vi.useFakeTimers();
  logs.logCaughtError.mockClear();
  logs.logDiagnostic.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

function journalOf(
  append: Mock<Append> = vi.fn<Append>(async () => undefined),
  observer?: (event: ChatJobEvent) => void,
): { append: Mock<Append>; journal: PicaAcpJournal } {
  return {
    append,
    journal: new PicaAcpJournal(doubleOf({ append }), "j1", observer),
  };
}

const turnEvent = doubleOf<ChatJobEvent>({ kind: "turn", turn: 1 });
const toolEvent = doubleOf<ChatJobEvent>({ kind: "tool" });

it("numbers stored entries in order", async () => {
  const { append, journal } = journalOf();

  await journal.record(toolEvent);
  await journal.record(turnEvent);

  expect(append).toHaveBeenNthCalledWith(1, "j1", 1, toolEvent);
  expect(append).toHaveBeenNthCalledWith(2, "j1", 2, turnEvent);
});

it("tells the observer about each entry and survives its failure", async () => {
  const observer = vi.fn(() => {
    throw new Error("view");
  });
  const { append, journal } = journalOf(undefined, observer);

  await journal.record(toolEvent);

  expect(observer).toHaveBeenCalledWith(toolEvent);
  expect(append).toHaveBeenCalledTimes(1);
  expect(logs.logCaughtError).toHaveBeenCalledWith(
    "PicaAcpJournal",
    expect.any(Error),
  );
});

it("keeps the numbering when a write fails and logs the failure", async () => {
  const append = vi
    .fn()
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValue(undefined);
  const { journal } = journalOf(append);

  await expect(journal.record(toolEvent)).rejects.toThrow("down");
  await journal.record(toolEvent);

  expect(append).toHaveBeenNthCalledWith(2, "j1", 1, toolEvent);
  expect(logs.logDiagnostic).toHaveBeenCalledWith(
    "PicaAcpJournal",
    "error",
    "[pages] A Pica job entry could not be stored.",
    expect.any(Error),
  );
});

it("logs a failed note without rejecting", async () => {
  const append = vi.fn(async () => {
    throw new Error("down");
  });
  const { journal } = journalOf(append);

  journal.note(toolEvent);
  await vi.runAllTimersAsync();

  expect(logs.logCaughtError).toHaveBeenCalledWith(
    "PicaAcpJob",
    expect.any(Error),
  );
});

it("collects text and writes it after the flush delay at a word boundary", async () => {
  const { append, journal } = journalOf();

  journal.text(1, false, "hello wor");
  journal.text(1, false, "ld");
  await vi.advanceTimersByTimeAsync(400);

  expect(append).toHaveBeenCalledTimes(1);
  expect(append).toHaveBeenCalledWith("j1", 1, {
    kind: "text",
    turn: 1,
    isReset: false,
    delta: "hello ",
  });

  await journal.drain();
  expect(append).toHaveBeenLastCalledWith("j1", 2, {
    kind: "text",
    turn: 1,
    isReset: false,
    delta: "world",
  });
});

it("keeps a single unfinished word until the text is finalized", async () => {
  const { append, journal } = journalOf();

  journal.text(1, true, "word");
  await vi.advanceTimersByTimeAsync(400);
  expect(append).not.toHaveBeenCalled();

  await journal.drain();
  expect(append).toHaveBeenCalledWith("j1", 1, {
    kind: "text",
    turn: 1,
    isReset: true,
    delta: "word",
  });
});

it("writes earlier text before a reset or another turn", async () => {
  const { append, journal } = journalOf();

  journal.text(1, false, "a");
  journal.text(1, true, "b");
  journal.text(2, false, "c");
  await journal.drain();

  expect(append.mock.calls.map((call) => call[2])).toEqual([
    { kind: "text", turn: 1, isReset: false, delta: "a" },
    { kind: "text", turn: 1, isReset: true, delta: "b" },
    { kind: "text", turn: 2, isReset: false, delta: "c" },
  ]);
});

it("finalizes retained text before a turn, answer or end entry", async () => {
  const { append, journal } = journalOf();

  journal.text(1, false, "tail");
  await journal.record(doubleOf<ChatJobEvent>({ kind: "end" }));

  expect(append.mock.calls.map((call) => call[2].kind)).toEqual([
    "text",
    "end",
  ]);
});

it("redacts credentials and does not finalize for other entries", async () => {
  const { append, journal } = journalOf();

  journal.text(1, false, "key sk-abcdefghijklmnopqrstuvwxyz0123456789 done ");
  await journal.record(toolEvent);
  await journal.drain();

  const text = append.mock.calls
    .map((call) => call[2])
    .filter((event) => event.kind === "text")
    .map((event) => event.delta)
    .join("");
  expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
});

it("logs a failed text write and goes on", async () => {
  const append = vi
    .fn()
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValue(undefined);
  const { journal } = journalOf(append);

  journal.text(1, false, "x");
  await journal.drain();
  await journal.record(toolEvent);

  expect(logs.logCaughtError).toHaveBeenCalledWith(
    "PicaAcpJournal",
    expect.any(Error),
  );
  expect(append).toHaveBeenLastCalledWith("j1", 1, toolEvent);
});

it("drains without text", async () => {
  const { append, journal } = journalOf();

  await journal.drain();

  expect(append).not.toHaveBeenCalled();
});

it("keeps all retained text when no word start can be located", async () => {
  const { append, journal } = journalOf();
  const exec = vi.spyOn(RegExp.prototype, "exec").mockReturnValueOnce(null);

  journal.text(1, false, "word");
  await vi.advanceTimersByTimeAsync(400);
  exec.mockRestore();

  expect(append).not.toHaveBeenCalled();
  await journal.drain();
  expect(append).toHaveBeenCalledTimes(1);
});
