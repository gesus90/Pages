import { expect, it, vi } from "vitest";

import { AgentJobAnswerError } from "@/backend/error/AgentJobAnswerError";

import { awaitAgentJobAnswer } from "./AgentJobAnswer";

import type { AgentJobWaiting, AwaitedAgentJob } from "./AgentJobAnswer";

const job = {
  agent: { id: "a" },
  sessionId: "s",
  jobId: "j",
} as unknown as AwaitedAgentJob;

function waiting(
  states: unknown[],
  messages: unknown[],
  extra: Partial<AgentJobWaiting> = {},
): AgentJobWaiting {
  let clock = 0;
  const queue = [...states];
  return {
    sessions: { job: async () => queue.shift() ?? null },
    messages: { messages: async () => messages },
    pollMilliseconds: 10,
    timeoutMilliseconds: 25,
    now: () => new Date((clock += 10)),
    wait: async () => undefined,
    ...extra,
  } as unknown as AgentJobWaiting;
}

it("returns the last assistant answer of a completed job", async () => {
  const result = await awaitAgentJobAnswer(
    job,
    waiting(
      [{ state: "running" }, { state: "completed" }],
      [{ role: "assistant", content: "hi" }],
    ),
  );

  expect(result).toBe("hi");
});

it("returns an empty answer without an assistant message", async () => {
  expect(
    await awaitAgentJobAnswer(
      job,
      waiting([{ state: "completed" }], [{ role: "user", content: "q" }]),
    ),
  ).toBe("");
  expect(
    await awaitAgentJobAnswer(job, waiting([{ state: "completed" }], [])),
  ).toBe("");
});

it("throws the terminal state of a failed job", async () => {
  const error = await awaitAgentJobAnswer(
    job,
    waiting(
      [{ state: "failed", errorCode: "boom", errorDetail: { stage: "start" } }],
      [],
    ),
  ).catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(AgentJobAnswerError);
  expect(error).toMatchObject({
    state: "failed",
    failureCode: "boom",
    detail: { stage: "start" },
  });
});

it("defaults a missing failure detail to null", async () => {
  const error = await awaitAgentJobAnswer(
    job,
    waiting([{ state: "stopped", errorCode: null }], []),
  ).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ state: "stopped", detail: null });
});

it("honors an explicit background task deadline", async () => {
  const error = await awaitAgentJobAnswer(
    job,
    waiting(
      Array.from({ length: 4 }, () => ({ state: "running" })),
      [],
    ),
  ).catch((caught: unknown) => caught);

  expect(error).toMatchObject({ state: "failed", failureCode: "timeout" });
});

it("keeps waiting for a chat job without a deadline", async () => {
  const states = Array.from({ length: 4 }, () => ({ state: "running" }));
  const result = await awaitAgentJobAnswer(
    job,
    waiting([...states, { state: "completed" }], [], {
      timeoutMilliseconds: undefined,
    }),
  );

  expect(result).toBe("");
});

it("waits with the real timer by default", async () => {
  vi.useFakeTimers();
  const withoutWait = waiting(
    [{ state: "running" }, { state: "completed" }],
    [],
    { wait: undefined },
  );

  const pending = awaitAgentJobAnswer(job, withoutWait);
  await vi.advanceTimersByTimeAsync(20);

  expect(await pending).toBe("");
  vi.useRealTimers();
});
