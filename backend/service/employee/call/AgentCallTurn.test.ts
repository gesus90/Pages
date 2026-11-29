import { beforeEach, expect, it, vi } from "vitest";

import { AgentCallTurn } from "./AgentCallTurn";

import type {
  AgentCallPhrase,
  AgentCallPhraseOutcome,
  AgentCallTurnOptions,
} from "./AgentCallTurn";

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("./AgentCallSentences", () => ({
  /** Cuts a sentence at every period; the rest waits for the flush. */
  AnswerSentenceSplitter: class {
    private buffer = "";
    private position = 0;

    /** Takes text and returns the sentences it finished. */
    public push(
      delta: string,
    ): { speech: string; start: number; end: number }[] {
      this.buffer += delta;
      const sentences = [];
      let cut = this.buffer.indexOf(".");
      while (cut >= 0) {
        sentences.push(this.take(cut + 1));
        cut = this.buffer.indexOf(".");
      }
      return sentences;
    }

    /** Returns the rest of the text as the last sentence. */
    public flush(): { speech: string; start: number; end: number }[] {
      return this.buffer === "" ? [] : [this.take(this.buffer.length)];
    }

    private take(length: number): {
      speech: string;
      start: number;
      end: number;
    } {
      const speech = this.buffer.slice(0, length);
      this.buffer = this.buffer.slice(length);
      const start = this.position;
      this.position += length;
      return { speech, start, end: this.position };
    }
  },
}));

let clock = 0;

function setup(
  speak: (phrase: AgentCallPhrase) => Promise<AgentCallPhraseOutcome> = async (
    phrase,
  ) => {
    phrase.markAudio();
    return { ok: true };
  },
): {
  turn: AgentCallTurn;
  emit: ReturnType<typeof vi.fn>;
  controller: AbortController;
  spoken: string[];
} {
  const controller = new AbortController();
  const emit = vi.fn();
  const spoken: string[] = [];
  const options: AgentCallTurnOptions = {
    speak: async (phrase) => {
      spoken.push(phrase.text);
      return speak(phrase);
    },
    emit,
    signal: controller.signal,
    now: () => (clock += 10),
    startedAt: 0,
  };
  return { turn: new AgentCallTurn(options), emit, controller, spoken };
}

beforeEach(() => {
  clock = 0;
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("speaks the sentences of an answer in order and reports timings", async () => {
  const { turn, spoken } = setup();
  turn.markTranscript();

  turn.text(1, "One. Tw", false);
  turn.text(1, "o. rest", false);
  turn.stored(1, "msg");
  turn.ended();
  turn.ended();
  await turn.finish();

  expect(spoken).toEqual(["One.", " Two.", " rest"]);
  expect(turn.reportedCount).toBe(3);
  expect(turn.failedStep).toBeNull();
  expect(turn.storedMessages.get(1)).toBe("msg");
  expect(turn.sentences.map((sentence) => sentence.segment)).toEqual([1, 1, 1]);
  const timings = turn.timings();
  expect(timings.transcriptMs).not.toBeNull();
  expect(timings.firstSentenceMs).not.toBeNull();
  expect(timings.firstAudioMs).not.toBeNull();
  expect(timings.answerMs).not.toBeNull();
});

it("starts a new segment on reset and flushes the old one", async () => {
  const { turn, spoken } = setup();

  turn.text(1, "old", false);
  turn.text(1, "new.", true);
  turn.ended();
  await turn.finish();

  expect(spoken).toEqual(["old", "new."]);
  expect(turn.lastSegmentOf(1)).toBe(2);
  expect(turn.lengthOf(1, 2)).toBe(4);
  expect(turn.lengthOf(1, 1)).toBeNull();
  expect(turn.lengthOf(9, 1)).toBeNull();
  expect(turn.lastSegmentOf(9)).toBeNull();
});

it("reports a missing synthesis setup once and stops speaking", async () => {
  const { turn, emit, spoken } = setup(async () => ({
    ok: false,
    code: "not_configured",
  }));

  turn.text(1, "A. B.", false);
  turn.ended();
  await turn.finish();

  expect(turn.failedStep).toBe("synthesis_not_configured");
  expect(emit).toHaveBeenCalledOnce();
  expect(emit).toHaveBeenCalledWith({
    type: "failed",
    code: "synthesis_not_configured",
  });
  expect(spoken).toEqual(["A."]);
  expect(turn.reportedCount).toBe(0);
});

it("reports other provider failures as failed synthesis", async () => {
  const { turn } = setup(async () => ({ ok: false, code: "provider_failed" }));

  turn.text(1, "A.", false);
  turn.ended();
  await turn.finish();

  expect(turn.failedStep).toBe("synthesis_failed");
});

it("logs a speaker that throws while the turn runs", async () => {
  const failure = new Error("tts");
  const { turn } = setup(async () => {
    throw failure;
  });

  turn.text(1, "A.", false);
  turn.ended();
  await turn.finish();

  expect(mocks.logged).toHaveBeenCalledWith("AgentCallTurn", failure);
  expect(turn.reportedCount).toBe(0);
});

it("stays silent when the speaker throws after a cancel", async () => {
  const { turn, controller } = setup(async (phrase) => {
    controller.abort();
    throw new Error("cancelled");
    void phrase;
  });

  turn.text(1, "A.", false);
  turn.ended();
  await turn.finish();

  expect(mocks.logged).not.toHaveBeenCalled();
});

it("drops the result of a phrase cancelled while speaking", async () => {
  const { turn, controller } = setup(async () => {
    controller.abort();
    return { ok: true };
  });

  turn.text(1, "A.", false);
  turn.ended();
  await turn.finish();

  expect(turn.reportedCount).toBe(0);
});

it("does not speak sentences once cancelled and does not flush the rest", async () => {
  const { turn, controller, spoken } = setup();
  turn.text(1, "A.", false);
  controller.abort();
  turn.text(1, "B. rest", false);
  turn.ended();

  await turn.finish();

  expect(spoken).toEqual([]);
  expect(turn.sentences.length).toBeGreaterThan(0);
});

it("waits a limited time for the end of a job after a cancel", async () => {
  vi.useFakeTimers();
  const { turn, controller } = setup();
  controller.abort();

  const finishing = turn.finish();
  await vi.advanceTimersByTimeAsync(15_000);

  await expect(finishing).resolves.toBeUndefined();
});

it("stops the settle timer when the job ends after a cancel", async () => {
  vi.useFakeTimers();
  const { turn, controller } = setup();

  const finishing = turn.finish();
  controller.abort();
  await Promise.resolve();
  turn.ended();

  await expect(finishing).resolves.toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});
