import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { DecisionModelError } from "@/backend/error/DecisionModelError";
import { logCaughtError } from "@/backend/logging/Logger";

import { DECISION_SIMULATION_CONNECTION } from "../../chat/ChatDecisionModels";
import { AgentPlanDecisionModel } from "./AgentPlanDecisionModel";
import { stub } from "./PlanBranchingTestFixture";

import type { PlanDecisionRequest } from "./AgentPlanDecisionModel";
import type { OpenRouterDecisionsResponse } from "../../conversation/OpenRouterDecisionsClient";
import type { AgentPlanDecision } from "@/definition/AgentPlan";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

const noul = (
  value: number,
  confidence: number | null,
  costUsd: number | null,
): OpenRouterDecisionsResponse => ({
  model: "m",
  costUsd,
  answers: { decision: { type: "noul", noul: value, confidence } },
});

const classification = stub<AgentPlanDecision>({
  id: "d",
  type: "decision",
  mode: "model",
  output: "classification",
  question: "Which?",
  cases: [
    { id: "c1", name: "Alpha" },
    { id: "c2", name: "Beta" },
  ],
  input: { kind: "source", nodeId: "t" },
});

const yesNo = stub<AgentPlanDecision>({
  ...classification,
  output: "boolean",
  cases: undefined,
});

function setup(
  options: {
    readonly model?: unknown;
    readonly response?: OpenRouterDecisionsResponse;
    readonly simulation?: { decide: ReturnType<typeof vi.fn> } | null;
  } = {},
): {
  readonly runner: AgentPlanDecisionModel;
  readonly calls: { readonly decide: ReturnType<typeof vi.fn> };
  readonly tasks: { readonly snapshot: ReturnType<typeof vi.fn> };
} {
  const calls = {
    decide: vi.fn(async () => options.response ?? noul(0.9, 0.5, 0.0123)),
  };
  const models = {
    resolve: vi.fn(async () =>
      "model" in options
        ? options.model
        : { connectionId: "c1", model: "m1", isDefault: false },
    ),
  };
  const tasks = { snapshot: vi.fn(async () => ({ markdown: "ticket" })) };
  const runner = new AgentPlanDecisionModel({
    tasks,
    models,
    calls,
    simulation: options.simulation ?? null,
  } as unknown as ConstructorParameters<typeof AgentPlanDecisionModel>[0]);
  return { runner, calls, tasks };
}

function request(
  decision: AgentPlanDecision,
  extra: Partial<PlanDecisionRequest> = {},
): PlanDecisionRequest {
  return {
    run: { userId: "u1" },
    snapshot: {
      plan: {
        projectId: "p",
        nodes: [{ id: "t", type: "task", taskId: "task" }],
      },
    },
    decision,
    results: new Map(),
    signal: new AbortController().signal,
    authorize: vi.fn(async () => undefined),
    ...extra,
  } as unknown as PlanDecisionRequest;
}

beforeEach(() => {
  vi.mocked(logCaughtError).mockClear();
});

describe("AgentPlanDecisionModel.run", () => {
  it("fails a decision whose settings are incomplete", async () => {
    const { runner } = setup();
    const incomplete = [
      { ...yesNo, mode: "boolean" },
      { ...yesNo, question: "  " },
      { ...yesNo, question: undefined },
      { ...classification, cases: [] },
    ].map((entry) => stub<AgentPlanDecision>(entry));

    for (const decision of incomplete)
      await expect(runner.run(request(decision))).resolves.toMatchObject({
        error: "plan_decision_input_invalid",
      });
  });

  it("answers yes or no with probability, confidence and cost", async () => {
    const { runner, calls } = setup();
    const result = await runner.run(request(yesNo));

    expect(result).toMatchObject({
      status: "succeeded",
      branch: "true",
      error: null,
      output: "true (probability 0.90, confidence 0.50, cost 0.012300 USD)",
      verdict: {
        decision: true,
        reason: "",
        model: "m1",
        sourceStepId: "t",
        isCorrected: false,
      },
    });
    expect(calls.decide).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "c1", timeoutMs: 120_000 }),
    );
  });

  it("answers no and omits what the provider did not state", async () => {
    const { runner } = setup({ response: noul(0.1, null, null) });
    const result = await runner.run(request(yesNo));

    expect(result).toMatchObject({
      branch: "false",
      output: "false (probability 0.10)",
    });
    expect(result.verdict).not.toHaveProperty("confidence");
    expect(result.verdict).not.toHaveProperty("costUsd");
  });

  it("reports a bare value when no detail is known", async () => {
    const response: OpenRouterDecisionsResponse = {
      model: "m",
      costUsd: null,
      answers: {
        decision: {
          type: "choice",
          choice: "Alpha",
          probabilities: null,
          confidence: null,
        },
      },
    };
    const { runner } = setup({ response });

    await expect(runner.run(request(classification))).resolves.toMatchObject({
      branch: "case:c1",
      output: "Alpha",
      verdict: { caseId: "c1" },
    });
  });
});

describe("AgentPlanDecisionModel.run sources and models", () => {
  it("keeps the activation of the source in the verdict", async () => {
    const decision = stub<AgentPlanDecision>({
      ...yesNo,
      input: { kind: "result", stepId: "a" },
    });
    const results = new Map([
      ["a", { status: "succeeded", name: "A", output: "text", activation: 4 }],
    ]);
    const { runner } = setup();

    await expect(
      runner.run(request(decision, { results: results as never })),
    ).resolves.toMatchObject({ verdict: { sourceActivation: 4 } });
  });

  it("fails without a readable source", async () => {
    const { runner } = setup();
    const unbound = stub<AgentPlanDecision>({ ...yesNo, input: undefined });

    await expect(runner.run(request(unbound))).resolves.toMatchObject({
      error: "plan_decision_input_invalid",
    });
  });

  it("names the missing model of the instance or of the decision", async () => {
    const { runner } = setup({ model: null });
    const own = stub<AgentPlanDecision>({
      ...yesNo,
      model: { connectionId: "c", model: "m" },
    });

    await expect(runner.run(request(yesNo))).resolves.toMatchObject({
      error: "plan_decision_model_missing",
    });
    await expect(runner.run(request(own))).resolves.toMatchObject({
      error: "plan_decision_model_unavailable",
    });
  });

  it("asks the simulation without calling the provider", async () => {
    const decide = vi.fn(async () => noul(0.8, null, null));
    const { runner, calls } = setup({
      model: { connectionId: DECISION_SIMULATION_CONNECTION, model: "sim" },
      simulation: { decide },
    });

    await expect(runner.run(request(yesNo))).resolves.toMatchObject({
      branch: "true",
    });
    expect(decide).toHaveBeenCalledWith("ticket", expect.any(Object));
    expect(calls.decide).not.toHaveBeenCalled();
  });

  it("fails when the simulation is not on", async () => {
    const { runner } = setup({
      model: { connectionId: DECISION_SIMULATION_CONNECTION, model: "sim" },
    });

    await expect(runner.run(request(yesNo))).resolves.toMatchObject({
      error: "plan_decision_model_missing",
    });
  });
});

describe("AgentPlanDecisionModel.run failures", () => {
  it("maps every failure of the call to a code of its own", async () => {
    const cases = {
      decision_no_model: "plan_decision_model_missing",
      decision_invalid: "plan_decision_answer_invalid",
      decision_timeout: "plan_decision_timeout",
    } as const;

    for (const [code, expected] of Object.entries(cases)) {
      const { runner, calls } = setup();
      calls.decide.mockRejectedValueOnce(
        new DecisionModelError(code as keyof typeof cases),
      );
      await expect(runner.run(request(yesNo))).resolves.toEqual({
        status: "failed",
        error: expected,
        output: null,
      });
    }
  });

  it("settles a cancelled step as cancelled", async () => {
    const { runner } = setup();
    const authorize = vi.fn().mockRejectedValue(new AgentPlanCancelledError());

    await expect(runner.run(request(yesNo, { authorize }))).resolves.toEqual({
      status: "cancelled",
      cancellation: "confirmed",
      output: null,
    });
  });

  it("settles an aborted call as cancelled", async () => {
    const { runner, calls } = setup();
    const controller = new AbortController();
    controller.abort();
    calls.decide.mockRejectedValueOnce(new Error("aborted"));

    await expect(
      runner.run(request(yesNo, { signal: controller.signal })),
    ).resolves.toMatchObject({ status: "cancelled" });
  });

  it("logs and fails on an unexpected error", async () => {
    const { runner, tasks } = setup();
    tasks.snapshot.mockRejectedValueOnce(new Error("boom"));

    await expect(runner.run(request(yesNo))).resolves.toEqual({
      status: "failed",
      error: "plan_step_failed",
      output: null,
    });
    expect(logCaughtError).toHaveBeenCalledOnce();
  });
});
