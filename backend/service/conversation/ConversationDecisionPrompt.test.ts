import { expect, it } from "vitest";

import { ConversationObserverError } from "@/backend/error/ConversationObserverError";

import {
  AGENT_MEANT_QUESTION,
  ANSWER_EXPECTED_QUESTION,
  NOBODY_OPTION,
  decisionQuestions,
  readDecisionProbabilities,
} from "./ConversationDecisionPrompt";

import type {
  ChoiceAnswer,
  OpenRouterDecisionsResponse,
} from "./OpenRouterDecisionsClient";
import type {
  DecisionCandidate,
  DecisionMaterial,
} from "./ConversationDecisionPrompt";

const candidates: DecisionCandidate[] = [
  { id: "a1", name: "Ada", username: "ada", role: "Dev", specialization: "TS" },
  { id: "a2", name: "Bob", username: "bob", role: " ", specialization: "" },
  {
    id: "a3",
    name: "Cy",
    username: "cy",
    role: "",
    specialization: "Ops",
  },
];

function materialOf(lines: DecisionMaterial["lines"]): DecisionMaterial {
  return { groupName: "Team", candidates, lines };
}

function responseOf(
  expected: OpenRouterDecisionsResponse["answers"][string] | undefined,
  meant: OpenRouterDecisionsResponse["answers"][string] | undefined,
): OpenRouterDecisionsResponse {
  return {
    model: "model",
    costUsd: null,
    answers: {
      ...(expected === undefined
        ? {}
        : { [ANSWER_EXPECTED_QUESTION]: expected }),
      ...(meant === undefined ? {} : { [AGENT_MEANT_QUESTION]: meant }),
    },
  };
}

const noul = { type: "noul", noul: 0.8, confidence: null } as const;

function choice(probabilities: Record<string, number> | null): ChoiceAnswer {
  return {
    type: "choice",
    choice: "ada",
    probabilities,
    confidence: null,
  };
}

it("states the group, the agents and the lines of the decision", () => {
  const { state, questions } = decisionQuestions(
    materialOf([
      {
        sequence: 1,
        author: "Eva",
        isAgent: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        text: "earlier",
        isExcerpt: true,
      },
      {
        sequence: 2,
        author: "Ada",
        isAgent: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        text: "judged",
        isExcerpt: false,
      },
    ]),
  );

  expect(state).toEqual({
    gruppe: "Team",
    agents: [
      { name: "Ada", username: "ada", spezialisierung: "Ada: Dev · TS" },
      { name: "Bob", username: "bob", spezialisierung: "Bob: keine Angabe" },
      { name: "Cy", username: "cy", spezialisierung: "Cy: Ops" },
    ],
    letzte_nachrichten: ["#1 Eva (Mensch) [Auszug, gekürzt]: earlier"],
    neue_nachricht: "#2 Ada (Agent): judged",
  });
  expect(questions[ANSWER_EXPECTED_QUESTION]?.type).toBe("noul");
  const meant = questions[AGENT_MEANT_QUESTION];
  expect(meant?.type).toBe("choice");
  expect(meant).toHaveProperty(["criteria", "ada"], "Ada: Dev · TS");
  expect(meant).toHaveProperty(["criteria", NOBODY_OPTION]);
});

it("states an empty new message when there are no lines", () => {
  const { state } = decisionQuestions(materialOf([]));

  expect(state.neue_nachricht).toBe("");
  expect(state.letzte_nachrichten).toEqual([]);
});

it("reads one probability per agent and for nobody", () => {
  const response = responseOf(noul, choice({ ada: 0.6, [NOBODY_OPTION]: 0.1 }));

  expect(readDecisionProbabilities(response, candidates)).toEqual({
    answerProbability: 0.8,
    options: [
      { agentId: "a1", probability: 0.6 },
      { agentId: "a2", probability: 0 },
      { agentId: "a3", probability: 0 },
      { agentId: null, probability: 0.1 },
    ],
  });
});

it("reads a response that names only nobody", () => {
  expect(
    readDecisionProbabilities(
      responseOf(noul, choice({ [NOBODY_OPTION]: 1 })),
      candidates,
    ).options.at(-1),
  ).toEqual({ agentId: null, probability: 1 });
});

it("counts an option the model left out as zero", () => {
  expect(
    readDecisionProbabilities(
      responseOf(noul, choice({ ada: 1 })),
      candidates,
    ).options.at(-1),
  ).toEqual({ agentId: null, probability: 0 });
});

it("refuses an answer that is missing, mistyped or without usable options", () => {
  const invalid = [
    responseOf(undefined, choice({ ada: 1 })),
    responseOf(noul, undefined),
    responseOf(choice({ ada: 1 }), choice({ ada: 1 })),
    responseOf(noul, noul),
    responseOf(noul, choice(null)),
    responseOf(noul, choice({ other: 1 })),
  ];

  for (const response of invalid) {
    expect(() => readDecisionProbabilities(response, candidates)).toThrow(
      ConversationObserverError,
    );
    expect(() => readDecisionProbabilities(response, candidates)).toThrow(
      "decision_invalid",
    );
  }
});
