import { expect, it, vi } from "vitest";

const logs = vi.hoisted(() => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

vi.mock("@/backend/logging/Logger", () => logs);

import {
  attemptPicaCloseoutStep,
  consumePicaAcpAnswer,
  savePicaAcpSession,
} from "./PicaAcpCloseout";

import type { PicaAcpJobDependencies } from "./PicaAcpJobDependencies";
import type { PicaAcpJobSpecification } from "./PicaAcpJobSpecification";
import type { Mock } from "vitest";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const specification = doubleOf<PicaAcpJobSpecification>({
  sessionId: "s1",
  actor: { id: "u1" },
  agent: {
    connection: { id: "c1" },
    model: "m",
    reasoningEffort: "high",
  },
  run: { runner: { profile: "p" } },
});

function storesOf(messages: readonly unknown[]): {
  save: Mock<() => Promise<void>>;
  dependencies: Pick<PicaAcpJobDependencies, "messages" | "acpSessions">;
} {
  const save = vi.fn(async () => undefined);
  return {
    save,
    dependencies: doubleOf<
      Pick<PicaAcpJobDependencies, "messages" | "acpSessions">
    >({
      messages: { messages: vi.fn(async () => messages) },
      acpSessions: { save },
    }),
  };
}

it("runs a closeout step", async () => {
  const task = vi.fn(async () => undefined);

  await attemptPicaCloseoutStep(task);

  expect(task).toHaveBeenCalledTimes(1);
  expect(logs.logCaughtError).not.toHaveBeenCalled();
});

it("logs a failed step and goes on", async () => {
  const error = new Error("boom");

  await expect(
    attemptPicaCloseoutStep(async () => {
      throw error;
    }),
  ).resolves.toBeUndefined();

  expect(logs.logCaughtError).toHaveBeenCalledWith("PicaAcpJob", error);
  expect(logs.logDiagnostic).toHaveBeenCalledWith(
    "PicaAcpJob",
    "error",
    "[pages] A Pica job closeout step failed.",
    error,
  );
});

it("stores nothing without an agent session", async () => {
  const { dependencies, save } = storesOf([]);

  await savePicaAcpSession(dependencies, specification, null);

  expect(save).not.toHaveBeenCalled();
});

it("stores the session through the last message", async () => {
  const { dependencies, save } = storesOf([{ id: "m1" }, { id: "m2" }]);

  await savePicaAcpSession(dependencies, specification, "a1");

  expect(save).toHaveBeenCalledWith({
    chatSessionId: "s1",
    userId: "u1",
    connectionId: "c1",
    model: "m",
    reasoningEffort: "high",
    profile: "p",
    acpSessionId: "a1",
    throughMessageId: "m2",
  });
});

it("stores a session of an empty conversation without a message", async () => {
  const { dependencies, save } = storesOf([]);

  await savePicaAcpSession(dependencies, specification, "a1");

  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ throughMessageId: null }),
  );
});

it("hands the last assistant message to the consumer", async () => {
  const consumeAnswer = vi.fn(async () => undefined);
  const messages = vi.fn(async () => [
    { role: "user", content: "q" },
    { role: "assistant", content: "a" },
  ]);

  await consumePicaAcpAnswer(
    doubleOf<Pick<PicaAcpJobDependencies, "messages" | "consumeAnswer">>({
      consumeAnswer,
      messages: { messages },
    }),
    "s1",
    true,
  );

  expect(consumeAnswer).toHaveBeenCalledWith("a");
});

it("hands over nothing for a stopped job, a missing consumer or a user message", async () => {
  const consumeAnswer = vi.fn(async () => undefined);
  const messages = vi.fn(async () => [{ role: "user", content: "q" }]);
  const withConsumer = doubleOf<
    Pick<PicaAcpJobDependencies, "messages" | "consumeAnswer">
  >({ consumeAnswer, messages: { messages } });

  await consumePicaAcpAnswer(withConsumer, "s1", false);
  await consumePicaAcpAnswer(
    doubleOf<Pick<PicaAcpJobDependencies, "messages" | "consumeAnswer">>({
      messages: { messages },
    }),
    "s1",
    true,
  );
  await consumePicaAcpAnswer(withConsumer, "s1", true);

  expect(consumeAnswer).not.toHaveBeenCalled();
});

it("hands over nothing for an empty conversation", async () => {
  const consumeAnswer = vi.fn(async () => undefined);

  await consumePicaAcpAnswer(
    doubleOf<Pick<PicaAcpJobDependencies, "messages" | "consumeAnswer">>({
      consumeAnswer,
      messages: { messages: vi.fn(async () => []) },
    }),
    "s1",
    true,
  );

  expect(consumeAnswer).not.toHaveBeenCalled();
});
