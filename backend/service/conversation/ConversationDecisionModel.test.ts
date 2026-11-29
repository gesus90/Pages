import { expect, it, vi } from "vitest";

import { ConversationObserverError } from "@/backend/error/ConversationObserverError";
import { DecisionModelError } from "@/backend/error/DecisionModelError";

import { ConversationDecisionModel } from "./ConversationDecisionModel";
import {
  AGENT_MEANT_QUESTION,
  ANSWER_EXPECTED_QUESTION,
  NOBODY_OPTION,
} from "./ConversationDecisionPrompt";

import { SimulatedConversationDecision } from "@/backend/agents/simulation/SimulatedConversationDecision";
import type { Mock } from "vitest";
import type { DecisionModelCalls } from "../chat/DecisionModelCalls";
import type { ChatDecisionSettingsService } from "../chat/ChatDecisionSettingsService";
import type { DecisionMaterial } from "./ConversationDecisionPrompt";
import type { OpenRouterDecisionsResponse } from "./OpenRouterDecisionsClient";

const material: DecisionMaterial = {
  groupName: "Team",
  candidates: [
    { id: "a1", name: "Ada", username: "ada", role: "", specialization: "" },
  ],
  lines: [
    {
      sequence: 1,
      author: "Eva",
      isAgent: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      text: "Ada, please help?",
      isExcerpt: false,
    },
  ],
};

const response: OpenRouterDecisionsResponse = {
  model: "build-1",
  costUsd: 0.01,
  answers: {
    [ANSWER_EXPECTED_QUESTION]: { type: "noul", noul: 0.9, confidence: null },
    [AGENT_MEANT_QUESTION]: {
      type: "choice",
      choice: "ada",
      probabilities: { ada: 0.8, [NOBODY_OPTION]: 0.2 },
      confidence: null,
    },
  },
};

interface ModelSetup {
  readonly model: ConversationDecisionModel;
  readonly decide: Mock<DecisionModelCalls["decide"]>;
}

function setup(
  options: {
    readonly assigned?: boolean;
    readonly simulation?: SimulatedConversationDecision | null;
    readonly decide?: DecisionModelCalls["decide"];
  } = {},
): ModelSetup {
  const decide = vi.fn<DecisionModelCalls["decide"]>(
    options.decide ?? (() => Promise.resolve(response)),
  );
  const model = new ConversationDecisionModel({
    settings: {
      resolve: vi.fn<ChatDecisionSettingsService["resolve"]>(() =>
        Promise.resolve(
          options.assigned === false
            ? null
            : { connectionId: "conn", model: "vendor/model" },
        ),
      ),
    },
    calls: { decide },
    simulation: options.simulation ?? null,
  });
  return { model, decide };
}

it("asks the model with the connection and returns probabilities and cost", async () => {
  const { model, decide } = setup();

  await expect(model.ask(material)).resolves.toEqual({
    model: "build-1",
    costUsd: 0.01,
    probabilities: {
      answerProbability: 0.9,
      options: [
        { agentId: "a1", probability: 0.8 },
        { agentId: null, probability: 0.2 },
      ],
    },
  });
  expect(decide).toHaveBeenCalledWith(
    expect.objectContaining({ connectionId: "conn", model: "vendor/model" }),
  );
});

it("refuses without an assigned model", async () => {
  const { model, decide } = setup({ assigned: false });

  await expect(model.ask(material)).rejects.toMatchObject({
    code: "decision_no_model",
  });
  expect(decide).not.toHaveBeenCalled();
});

it("answers from the simulation without calling the provider", async () => {
  const { model, decide } = setup({
    simulation: new SimulatedConversationDecision({
      isActive: true,
      scenario: "ok",
    }),
  });

  const answer = await model.ask(material);

  expect(answer).toMatchObject({ model: "simulation", costUsd: null });
  expect(decide).not.toHaveBeenCalled();
});

it("turns the code of a failed call into an observer error", async () => {
  const { model } = setup({
    decide: () => Promise.reject(new DecisionModelError("decision_timeout")),
  });

  const error = await model.ask(material).catch((caught: unknown) => caught);

  expect(error).toBeInstanceOf(ConversationObserverError);
  expect(error).toMatchObject({ code: "decision_timeout" });
});

it("rethrows an error that is no decision error", async () => {
  const failure = new Error("boom");
  const { model } = setup({ decide: () => Promise.reject(failure) });

  await expect(model.ask(material)).rejects.toBe(failure);
});
