import { expect, it } from "vitest";

import { CONVERSATION_DEFAULT_DECISION_RULES } from "@/definition/ConversationDecision";

import { settleDecision } from "./ConversationDecisionOutcome";

import type { ConversationDecisionRules } from "@/definition/ConversationDecision";
import type { DecisionOption } from "./ConversationDecisionPrompt";
import type { DecisionInput } from "./ConversationDecisionOutcome";

const rules: ConversationDecisionRules = CONVERSATION_DEFAULT_DECISION_RULES;

function answer(
  answerProbability: number,
  options: readonly DecisionOption[],
): DecisionInput {
  return {
    kind: "answer",
    model: "model",
    costUsd: null,
    probabilities: { answerProbability, options },
  };
}

it("starts nobody and tells why when the model is missing or failed", () => {
  expect(
    settleDecision({ kind: "failure", fallback: "no_model" }, rules),
  ).toEqual({
    outcome: "unavailable",
    fallback: "no_model",
    responderIds: [],
    model: null,
    answerProbability: null,
    options: [],
  });
});

it("answers nobody below the answer threshold", () => {
  const settled = settleDecision(
    answer(0.59, [
      { agentId: null, probability: 0.1 },
      { agentId: "a1", probability: 0.9 },
    ]),
    rules,
  );

  expect(settled).toMatchObject({
    outcome: "nobody",
    fallback: "none",
    responderIds: [],
    model: "model",
    answerProbability: 0.59,
  });
  expect(settled.options.map((option) => option.agentId)).toEqual(["a1", null]);
});

it("answers nobody without any agent option", () => {
  expect(
    settleDecision(answer(0.9, [{ agentId: null, probability: 1 }]), rules)
      .outcome,
  ).toBe("nobody");
});

it("answers nobody when nobody is as probable as the best agent", () => {
  const settled = settleDecision(
    answer(0.9, [
      { agentId: null, probability: 0.5 },
      { agentId: "a1", probability: 0.5 },
    ]),
    rules,
  );

  expect(settled.outcome).toBe("nobody");
  expect(settled.options.map((option) => option.agentId)).toEqual(["a1", null]);
});

it("answers nobody when the best agent misses the responsibility threshold", () => {
  expect(
    settleDecision(
      answer(0.9, [
        { agentId: "a1", probability: 0.49 },
        { agentId: null, probability: 0.1 },
      ]),
      rules,
    ).outcome,
  ).toBe("nobody");
});

it("answers with the best agent alone when no nobody option exists", () => {
  expect(
    settleDecision(answer(0.6, [{ agentId: "a1", probability: 0.5 }]), rules),
  ).toMatchObject({ outcome: "responders", responderIds: ["a1"] });
});

it("adds further agents above the second threshold up to the limit", () => {
  const options = [
    { agentId: "a1", probability: 0.5 },
    { agentId: "a2", probability: 0.4 },
    { agentId: "a3", probability: 0.4 },
    { agentId: null, probability: 0.1 },
  ];

  expect(settleDecision(answer(0.8, options), rules).responderIds).toEqual([
    "a1",
    "a2",
  ]);
  expect(
    settleDecision(answer(0.8, options), { ...rules, maximumResponders: 3 })
      .responderIds,
  ).toEqual(["a1", "a2", "a3"]);
});

it("skips an agent below the second threshold", () => {
  const settled = settleDecision(
    answer(0.8, [
      { agentId: "a1", probability: 0.6 },
      { agentId: "a2", probability: 0.39 },
    ]),
    rules,
  );

  expect(settled.responderIds).toEqual(["a1"]);
});
