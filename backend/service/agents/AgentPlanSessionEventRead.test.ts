import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanSessionEvents } from "./AgentPlanSessionEventRead";

import type { AgentSessionEventPage } from "@/definition/AgentSessionJournal";

const readRunForReading = vi.hoisted(() => vi.fn());
const chunkAgentRead = vi.hoisted(() => vi.fn((value: unknown) => value));

vi.mock("./diagnosis/RunReading", () => ({ readRunForReading }));
vi.mock("./AgentReadChunking", () => ({ chunkAgentRead }));
vi.mock("./sessions/AgentSessionJournal", () => ({ MAXIMUM_EVENT_TEXT: 5 }));
vi.mock("./AgentPlanOutput", () => ({
  sanitizeArtifactText: (text: string) => text.replaceAll("secret", "***"),
}));

const BASE = { planId: "p", runId: "r", stepId: "s", attemptId: "a" };

function historyOf(...texts: string[]): AgentSessionEventPage {
  return {
    events: texts.map((text) => ({ text, isTruncated: false })),
  } as unknown as AgentSessionEventPage;
}

interface Read {
  readonly sessionEvents: {
    readonly key: object;
    readonly history: AgentSessionEventPage;
    readonly isFiltered: boolean;
  };
  readonly startedBy: object;
  readonly hiddenFields: readonly string[];
}

async function read(
  input: unknown,
  history = historyOf("abc"),
  withPlans = false,
): Promise<{ result: Read; historyCall: ReturnType<typeof vi.fn> }> {
  const historyCall = vi.fn(() => Promise.resolve(history));
  const sessions: object = { history: historyCall };
  const plans: object = {};
  const result = await readPlanSessionEvents(
    sessions as never,
    "user",
    input,
    withPlans ? (plans as never) : undefined,
  );
  return { result: result as unknown as Read, historyCall };
}

beforeEach(() => {
  readRunForReading.mockReset();
});

describe("readPlanSessionEvents", () => {
  it("reads the page with its defaults", async () => {
    const { result, historyCall } = await read(BASE);
    expect(historyCall).toHaveBeenCalledWith("user", BASE, {
      after: 0,
      before: undefined,
      limit: 16,
    });
    expect(result.sessionEvents.isFiltered).toBe(false);
    expect(result.hiddenFields).toEqual([]);
    expect(result.startedBy).toEqual({ id: "", displayName: "" });
  });

  it("reads explicit bounds", async () => {
    const { historyCall } = await read({
      ...BASE,
      after: 2,
      before: 9,
      limit: 4,
      cursor: "c",
      maxBytes: 100,
    });
    expect(historyCall).toHaveBeenCalledWith("user", BASE, {
      after: 2,
      before: 9,
      limit: 4,
    });
    expect(chunkAgentRead).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ cursor: "c", maxBytes: 100 }),
    );
  });

  it.each([
    [{ ...BASE, attemptId: "" }],
    [{ ...BASE, attemptId: 1 }],
    [{ ...BASE, attemptId: "x".repeat(301) }],
    [{ ...BASE, after: -1 }],
    [{ ...BASE, after: 1.5 }],
    [{ ...BASE, after: "1" }],
    [{ ...BASE, before: 0 }],
    [{ ...BASE, after: 3, before: 3 }],
    [{ ...BASE, limit: 33 }],
    [{ ...BASE, limit: 0 }],
    [{ ...BASE, extra: 1 }],
    [null],
  ])("refuses the invalid input %j", async (input) => {
    await expect(read(input)).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
  });

  it("filters and truncates the text of the events", async () => {
    const { result } = await read(
      BASE,
      historyOf("a secret", "abcdefgh", "ok"),
    );
    const events = result.sessionEvents.history.events as unknown as {
      text: string;
      isTruncated: boolean;
    }[];
    expect(events.map((event) => event.text)).toEqual(["a ***", "abcde", "ok"]);
    expect(events.map((event) => event.isTruncated)).toEqual([
      false,
      true,
      false,
    ]);
    expect(result.sessionEvents.isFiltered).toBe(true);
  });

  it("keeps an already truncated event truncated", async () => {
    const history = {
      events: [{ text: "ab", isTruncated: true }],
    } as unknown as AgentSessionEventPage;
    const { result } = await read(BASE, history);
    expect(
      (result.sessionEvents.history.events[0] as { isTruncated: boolean })
        .isTruncated,
    ).toBe(true);
  });
});

describe("readPlanSessionEvents of a run", () => {
  it("refuses a run of another plan", async () => {
    readRunForReading.mockResolvedValue({
      run: { planId: "other" },
      startedBy: { id: "u" },
      hiddenFields: [],
    });
    await expect(read(BASE, historyOf(), true)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("reads a visible run of the plan", async () => {
    readRunForReading.mockResolvedValue({
      run: { planId: "p" },
      startedBy: { id: "u" },
      hiddenFields: [],
    });
    const { result } = await read(BASE, historyOf("abc"), true);
    expect(result.startedBy).toEqual({ id: "u" });
    expect(result.hiddenFields).toEqual([]);
  });

  it("blanks the text when the run hides fields", async () => {
    readRunForReading.mockResolvedValue({
      run: { planId: "p" },
      startedBy: { id: "u" },
      hiddenFields: ["x"],
    });
    const { result } = await read(BASE, historyOf("abc"), true);
    expect(result.sessionEvents.isFiltered).toBe(true);
    expect(result.hiddenFields).toEqual(["x", "events.text"]);
    expect(result.sessionEvents.history.events[0]).toEqual({
      text: "",
      isTruncated: false,
    });
  });
});
