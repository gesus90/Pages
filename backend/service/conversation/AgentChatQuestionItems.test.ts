import { expect, it } from "vitest";

import {
  answeredOutcome,
  questionItems,
  questionText,
  readQuestionAnswers,
} from "./AgentChatQuestionItems";

import type {
  AgentQuestionAnswer,
  AgentQuestionItem,
} from "@/definition/AgentChatQuestion";

const items = questionItems([
  {
    text: " Which? ",
    options: [" A ", "B", "C"],
    recommended: 1,
    isMultipleChoice: false,
  },
  {
    text: "Many?",
    options: ["X", "Y"],
    recommended: 9,
    isMultipleChoice: true,
  },
  {
    text: "Negative?",
    options: ["P", "Q"],
    recommended: -1,
    isMultipleChoice: true,
  },
]);

function invalid(input: unknown): void {
  expect(() => readQuestionAnswers(input, items)).toThrow(
    expect.objectContaining({ code: "invalid" }),
  );
}

const valid = [
  { questionId: "q1", optionIds: ["o2"] },
  { questionId: "q2", optionIds: ["o1", "o1", "o2"], freeText: " note " },
  { questionId: "q3", freeText: "only text" },
];

it("builds items with the recommended option first", () => {
  expect(items[0]).toEqual({
    id: "q1",
    text: "Which?",
    isMultipleChoice: false,
    options: [
      { id: "o2", label: "B", isRecommended: true },
      { id: "o1", label: "A", isRecommended: false },
      { id: "o3", label: "C", isRecommended: false },
    ],
  });
  expect(items[1]?.options[0]).toEqual({
    id: "o1",
    label: "X",
    isRecommended: true,
  });
  expect(items[2]?.options[0]?.id).toBe("o1");
});

it("renders the text of the question message", () => {
  expect(questionText(items.slice(0, 1))).toBe(
    "❓ Which?\n- B (empfohlen)\n- A\n- C",
  );
  expect(questionText(items.slice(0, 2))).toContain("\n\n❓ Many?");
});

it("reads valid answers", () => {
  expect(readQuestionAnswers(valid, items)).toEqual([
    { questionId: "q1", optionIds: ["o2"], freeText: null },
    { questionId: "q2", optionIds: ["o1", "o2"], freeText: "note" },
    { questionId: "q3", optionIds: [], freeText: "only text" },
  ]);
});

it("treats an empty or null free text as none", () => {
  const answers = readQuestionAnswers(
    [
      { questionId: "q1", optionIds: ["o1"], freeText: "  " },
      { questionId: "q2", optionIds: ["o1"], freeText: null },
      { questionId: "q3", optionIds: ["o1"] },
    ],
    items,
  );

  expect(answers.map((answer) => answer.freeText)).toEqual([null, null, null]);
});

it("refuses malformed answers", () => {
  invalid("nope");
  invalid([null]);
  invalid([[]]);
  invalid(valid.slice(0, 2));
  invalid([{ questionId: "q1" }, ...valid.slice(1)]);
  invalid([{ questionId: "q1", optionIds: [] }, ...valid.slice(1)]);
  invalid([{ questionId: "q1", optionIds: "o1" }, ...valid.slice(1)]);
  invalid([{ questionId: "q1", optionIds: ["zz"] }, ...valid.slice(1)]);
  invalid([{ questionId: "q1", optionIds: [1] }, ...valid.slice(1)]);
  invalid([{ questionId: "q1", optionIds: ["o1", "o2"] }, ...valid.slice(1)]);
  invalid([
    { questionId: "q1", optionIds: ["o1"], freeText: 5 },
    ...valid.slice(1),
  ]);
});

it("refuses a free text beyond its limit", () => {
  expect(() =>
    readQuestionAnswers(
      [{ questionId: "q1", freeText: "x".repeat(100_000) }, ...valid.slice(1)],
      items,
    ),
  ).toThrow(expect.objectContaining({ code: "too_long" }));
});

it("tells the agent the chosen labels", () => {
  const answers: AgentQuestionAnswer[] = [
    { questionId: "q1", optionIds: ["o2"], freeText: null },
    { questionId: "q2", optionIds: ["o2"], freeText: "why" },
  ];
  const subject: readonly AgentQuestionItem[] = items;

  const outcome = answeredOutcome(
    { id: "id", items: subject },
    { answers, answeredBy: "Ann" },
  );

  expect(outcome).toEqual({
    status: "answered",
    questionId: "id",
    answeredBy: "Ann",
    answers: [
      {
        question: "Which?",
        chosen: ["B"],
        freeText: null,
        isRecommendedChosen: true,
      },
      {
        question: "Many?",
        chosen: ["Y"],
        freeText: "why",
        isRecommendedChosen: false,
      },
      {
        question: "Negative?",
        chosen: [],
        freeText: null,
        isRecommendedChosen: false,
      },
    ],
  });
});
