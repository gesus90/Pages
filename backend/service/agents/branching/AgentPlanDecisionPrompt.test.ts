import { describe, expect, it, vi } from "vitest";

import { DecisionModelError } from "@/backend/error/DecisionModelError";

import { stub } from "./PlanBranchingTestFixture";
import {
  PLAN_DECISION_QUESTION_KEY,
  decisionQuestions,
  readDecisionModelAnswer,
  readDecisionSource,
} from "./AgentPlanDecisionPrompt";

import type { AgentPlanTasks } from "../AgentPlanTasks";
import type { OpenRouterDecisionsResponse } from "../../conversation/OpenRouterDecisionsClient";
import type { AgentPlanDecision } from "@/definition/AgentPlan";

function decision(extra: Partial<AgentPlanDecision> = {}): AgentPlanDecision {
  return stub<AgentPlanDecision>({
    id: "d",
    type: "decision",
    mode: "model",
    question: "  Is it fine?  ",
    ...extra,
  });
}

const classification = decision({
  output: "classification",
  cases: [
    { id: "c1", name: "Alpha" },
    { id: "c2", name: "Beta" },
  ],
});

function response(
  answer: OpenRouterDecisionsResponse["answers"][string] | undefined,
): OpenRouterDecisionsResponse {
  return {
    model: "m",
    costUsd: null,
    answers: answer ? { [PLAN_DECISION_QUESTION_KEY]: answer } : {},
  };
}

describe("decisionQuestions", () => {
  it("asks a yes or no question with the data notice", () => {
    const question = decisionQuestions(decision())[PLAN_DECISION_QUESTION_KEY];

    expect(question).toMatchObject({ type: "noul" });
    expect(question?.instructions).toMatch(/^Is it fine\?\n\n.*data only/u);
  });

  it("asks a choice question over the values", () => {
    expect(decisionQuestions(classification).decision).toMatchObject({
      type: "choice",
      criteria: { Alpha: "Alpha", Beta: "Beta" },
    });
  });

  it("tolerates a missing question and missing values", () => {
    const bare = decision({ question: undefined, output: "classification" });

    const question = decisionQuestions(bare).decision;

    expect(question).toMatchObject({ criteria: {} });
    expect(question?.instructions).toMatch(/^\n\n/u);
  });
});

describe("readDecisionModelAnswer", () => {
  it("reads yes from the threshold on", () => {
    expect(
      readDecisionModelAnswer(
        response({ type: "noul", noul: 0.5, confidence: 0.9 }),
        decision(),
      ),
    ).toEqual({ decision: true, probability: 0.5, confidence: 0.9 });
    expect(
      readDecisionModelAnswer(
        response({ type: "noul", noul: 0.49, confidence: null }),
        decision(),
      ).decision,
    ).toBe(false);
  });

  it("rejects a missing or mistyped yes or no answer", () => {
    const wrong = response({
      type: "choice",
      choice: "Alpha",
      probabilities: null,
      confidence: null,
    });

    expect(() =>
      readDecisionModelAnswer(response(undefined), decision()),
    ).toThrow(DecisionModelError);
    expect(() => readDecisionModelAnswer(wrong, decision())).toThrow(
      DecisionModelError,
    );
  });

  it("reads the chosen value with its probability", () => {
    expect(
      readDecisionModelAnswer(
        response({
          type: "choice",
          choice: "Beta",
          probabilities: { Beta: 0.8 },
          confidence: 0.7,
        }),
        classification,
      ),
    ).toEqual({
      decision: "Beta",
      caseId: "c2",
      probability: 0.8,
      confidence: 0.7,
    });
  });

  it("has no probability when the model gave none", () => {
    const answer = (
      probabilities: Record<string, number> | null,
    ): number | null =>
      readDecisionModelAnswer(
        response({
          type: "choice",
          choice: "Alpha",
          probabilities,
          confidence: null,
        }),
        classification,
      ).probability;

    expect(answer(null)).toBeNull();
    expect(answer({})).toBeNull();
  });

  it("rejects a choice for a decision without values", () => {
    const choice = response({
      type: "choice",
      choice: "Alpha",
      probabilities: null,
      confidence: null,
    });

    expect(() =>
      readDecisionModelAnswer(choice, decision({ output: "classification" })),
    ).toThrow(DecisionModelError);
  });

  it("rejects a mistyped or unknown choice", () => {
    const noul = response({ type: "noul", noul: 1, confidence: null });
    const unknown = response({
      type: "choice",
      choice: "Gamma",
      probabilities: null,
      confidence: null,
    });

    expect(() => readDecisionModelAnswer(noul, classification)).toThrow(
      DecisionModelError,
    );
    expect(() => readDecisionModelAnswer(unknown, classification)).toThrow(
      DecisionModelError,
    );
  });
});

describe("readDecisionSource", () => {
  const snapshot = vi.fn(async () => ({ markdown: "ticket text" }));
  const ticket = stub<Pick<AgentPlanTasks, "snapshot">>({ snapshot });

  function request(
    bound: AgentPlanDecision,
    results: Record<string, object> = {},
    nodes: unknown[] = [{ id: "t", type: "task", taskId: "task-1" }],
  ): Parameters<typeof readDecisionSource>[1] {
    return {
      run: { userId: "u1" },
      snapshot: { plan: { projectId: "p1", nodes } },
      decision: bound,
      results: new Map(
        Object.entries(results).map(([id, value]) => [id, stub(value)]),
      ),
    } as unknown as Parameters<typeof readDecisionSource>[1];
  }

  it("is null for an unbound decision", async () => {
    await expect(
      readDecisionSource(ticket, request(decision())),
    ).resolves.toBeNull();
  });

  it("reads the current result of an agent without its report", async () => {
    const bound = decision({ input: { kind: "result", stepId: "a" } });
    const results = {
      a: {
        status: "succeeded",
        name: "Writer",
        activation: 2,
        output: "Done\n```pages-report x\n{}\n```",
      },
    } as const;

    await expect(
      readDecisionSource(ticket, request(bound, results)),
    ).resolves.toEqual({
      nodeId: "a",
      activation: 2,
      label: 'the text result of "Writer"',
      text: "Done",
    });
  });

  it("defaults the activation of a result to 1", async () => {
    const bound = decision({ input: { kind: "result", stepId: "a" } });
    const results = { a: { status: "succeeded", name: "W", output: "x" } };

    await expect(
      readDecisionSource(ticket, request(bound, results)),
    ).resolves.toMatchObject({ activation: 1 });
  });

  it("is null for an unfinished, missing or empty result", async () => {
    const bound = decision({ input: { kind: "result", stepId: "a" } });

    const variants: Record<string, object>[] = [
      {},
      { a: { status: "failed", name: "W", output: "x" } },
      { a: { status: "succeeded", name: "W", output: null } },
    ];

    for (const results of variants)
      await expect(
        readDecisionSource(ticket, request(bound, results)),
      ).resolves.toBeNull();
  });

  it("reads a ticket anew with the rights of the executor", async () => {
    const bound = decision({ input: { kind: "source", nodeId: "t" } });

    await expect(readDecisionSource(ticket, request(bound))).resolves.toEqual({
      nodeId: "t",
      label: "a ticket",
      text: "ticket text",
    });
    expect(snapshot).toHaveBeenCalledWith("u1", "p1", "task-1");
  });

  it("is null when the bound node is no ticket", async () => {
    const bound = decision({ input: { kind: "source", nodeId: "t" } });

    await expect(
      readDecisionSource(ticket, request(bound, {}, [])),
    ).resolves.toBeNull();
  });

  it("never shortens a source that is too long", async () => {
    const long = stub<Pick<AgentPlanTasks, "snapshot">>({
      snapshot: vi.fn(async () => ({ markdown: "x".repeat(100_001) })),
    });
    const bound = decision({ input: { kind: "source", nodeId: "t" } });

    await expect(readDecisionSource(long, request(bound))).resolves.toBeNull();
  });
});
