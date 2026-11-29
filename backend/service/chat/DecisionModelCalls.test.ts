import { expect, it, vi } from "vitest";

import { DecisionModelCalls } from "./DecisionModelCalls";

import type { DecisionModelCallsDependencies } from "./DecisionModelCalls";
import type { Mock } from "vitest";

const logCaughtError = vi.hoisted(() => vi.fn());

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError }));

const RESPONSE = { answers: {}, costUsd: 0 };

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function callsOf(
  overrides: {
    encrypted?: string | null;
    decrypt?: () => string;
  } = {},
): { calls: DecisionModelCalls; decide: Mock<() => Promise<never>> } {
  const decide = vi.fn(async () => doubleOf<never>(RESPONSE));
  const dependencies: DecisionModelCallsDependencies = {
    connections: {
      findSecretEncrypted: vi.fn(async () =>
        overrides.encrypted === undefined ? "enc" : overrides.encrypted,
      ),
    },
    cipher: { decrypt: overrides.decrypt ?? vi.fn(() => "key") },
    client: { decide },
  };
  return { calls: new DecisionModelCalls(dependencies), decide };
}

it("decrypts the key and passes the optional values on", async () => {
  const { calls, decide } = callsOf();
  const signal = new AbortController().signal;

  await expect(
    calls.decide({
      connectionId: "c1",
      model: "m",
      state: "s",
      questions: {},
      timeoutMs: 5,
      signal,
    }),
  ).resolves.toBe(RESPONSE);
  expect(decide).toHaveBeenCalledWith({
    apiKey: "key",
    model: "m",
    state: "s",
    questions: {},
    timeoutMs: 5,
    signal,
  });
});

it("leaves out the optional values when absent", async () => {
  const { calls, decide } = callsOf();

  await calls.decide({
    connectionId: "c1",
    model: "m",
    state: {},
    questions: {},
  });

  expect(decide).toHaveBeenCalledWith({
    apiKey: "key",
    model: "m",
    state: {},
    questions: {},
  });
});

it("refuses a connection without a stored key", async () => {
  const { calls, decide } = callsOf({ encrypted: null });

  await expect(
    calls.decide({ connectionId: "c1", model: "m", state: "", questions: {} }),
  ).rejects.toThrow("decision_no_model");
  expect(decide).not.toHaveBeenCalled();
});

it("treats a key that no longer decrypts as missing and logs it", async () => {
  const failure = new Error("bad");
  const { calls } = callsOf({
    decrypt: () => {
      throw failure;
    },
  });

  await expect(
    calls.decide({ connectionId: "c1", model: "m", state: "", questions: {} }),
  ).rejects.toThrow("decision_no_model");
  expect(logCaughtError).toHaveBeenCalledWith("DecisionModelCalls", failure);
});
