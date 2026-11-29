import { expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { ConversationError } from "@/backend/error/ConversationError";

import {
  AGENT_ASK_TOOL,
  AGENT_SAY_TOOL,
  registerAgentChatInteractionTools,
} from "./AgentChatInteractionTools";

import type { AgentChatInteractionParts } from "./AgentChatInteractionTools";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { RuntimeToolRegistry } from "@/backend/agents/runtime/RuntimeToolRegistry";
import type {
  AgentChatInteractions,
  AgentQuestionOutcome,
} from "@/definition/AgentChatQuestion";
import type { PicaArchiveConfirmation } from "../PicaArchiveConfirmation";
import type { PicaPlanConfirmation } from "../PicaPlanConfirmation";
import type { PicaToolOutcome } from "../PicaToolSchemas";

interface Registered {
  readonly execute: (
    input: unknown,
    context: RuntimeExecutionContext,
  ) => Promise<PicaToolOutcome>;
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const context = doubleOf<RuntimeExecutionContext>({
  runId: "run-1",
  signal: new AbortController().signal,
});

const question = { question: "Delete?", options: ["Yes", "No"] };

function answered(
  isRecommendedChosen: boolean,
  freeText: string | null = null,
): AgentQuestionOutcome {
  return {
    status: "answered",
    questionId: "q",
    answeredBy: "Ann",
    answers: [
      { question: "Delete?", chosen: ["Yes"], freeText, isRecommendedChosen },
    ],
  };
}

interface Fixture {
  readonly interactions: {
    readonly say: Mock;
    readonly ask: Mock;
  };
  readonly approvals: { readonly isHeld: Mock; readonly grant: Mock };
  readonly archiveConfirmations: { readonly claimQuestion: Mock };
  readonly run: (id: string, input: unknown) => Promise<PicaToolOutcome>;
}

function setup(
  overrides: {
    readonly isAdmitted?: boolean;
    readonly isHeld?: boolean;
    readonly turnId?: string;
    readonly archive?: boolean;
    readonly claim?: ((isApproved: boolean) => boolean) | null;
  } = {},
): Fixture {
  const tools = new Map<string, Registered>();
  const registry = doubleOf<RuntimeToolRegistry>({
    register: (definition: Registered & { id: string }) =>
      tools.set(definition.id, definition),
  });
  const interactions = {
    say: vi.fn(async () => ({ messageId: "m1" })),
    ask: vi.fn(async () => answered(true)),
  };
  const approvals = {
    isHeld: vi.fn(() => overrides.isHeld ?? true),
    grant: vi.fn(() => true),
  };
  const archiveConfirmations = {
    claimQuestion: vi.fn(() => overrides.claim ?? null),
  };
  const parts: AgentChatInteractionParts = {
    interactions: doubleOf<AgentChatInteractions>(interactions),
    approvals: doubleOf<PicaPlanConfirmation>(approvals),
    archiveConfirmations: overrides.archive
      ? doubleOf<PicaArchiveConfirmation>(archiveConfirmations)
      : undefined,
    turnId: overrides.turnId,
    admit: vi.fn(async () => overrides.isAdmitted ?? true),
  };
  registerAgentChatInteractionTools(registry, parts);
  const run = (id: string, input: unknown): Promise<PicaToolOutcome> => {
    const found = tools.get(id);
    if (!found) throw new Error(`missing ${id}`);
    return found.execute(input, context);
  };
  return { interactions, approvals, archiveConfirmations, run };
}

function resultOf(outcome: PicaToolOutcome): Record<string, unknown> {
  return JSON.parse(outcome.result ?? "{}") as Record<string, unknown>;
}

const confirms = { tool: "tasks.delete", parameters: { id: "1" } };

it("says an interim message", async () => {
  const { interactions, run } = setup();
  const outcome = await run(AGENT_SAY_TOOL, { text: "working" });
  expect(interactions.say).toHaveBeenCalledWith("working");
  expect(resultOf(outcome)["messageId"]).toBe("m1");
});

it("refuses say and ask beyond the step budget", async () => {
  const { run } = setup({ isAdmitted: false });
  const expected = { ok: false, result: null, error: "STEP_LIMIT" };
  await expect(run(AGENT_SAY_TOOL, { text: "x" })).resolves.toEqual(expected);
  await expect(run(AGENT_ASK_TOOL, { questions: [question] })).resolves.toEqual(
    expected,
  );
});

it("maps conversation refusals and rethrows other errors on say", async () => {
  const { interactions, run } = setup();
  interactions.say.mockRejectedValueOnce(new ConversationError("too_long"));
  await expect(run(AGENT_SAY_TOOL, { text: "x" })).resolves.toMatchObject({
    error: "INVALID_REQUEST",
  });
  interactions.say.mockRejectedValueOnce(new ConversationError("not_found"));
  await expect(run(AGENT_SAY_TOOL, { text: "x" })).resolves.toMatchObject({
    error: "CHAT_UNAVAILABLE",
  });
  interactions.say.mockRejectedValueOnce(new Error("boom"));
  await expect(run(AGENT_SAY_TOOL, { text: "x" })).rejects.toThrow("boom");
});

it("asks a plain question with defaults and continues", async () => {
  const { interactions, run } = setup();
  const outcome = await run(AGENT_ASK_TOOL, {
    questions: [{ ...question, recommended: 1, multiple: true }, question],
    timeoutMinutes: 5,
  });
  expect(interactions.ask).toHaveBeenCalledWith(
    {
      items: [
        {
          text: "Delete?",
          options: ["Yes", "No"],
          recommended: 1,
          isMultipleChoice: true,
        },
        {
          text: "Delete?",
          options: ["Yes", "No"],
          recommended: 0,
          isMultipleChoice: false,
        },
      ],
      timeoutMinutes: 5,
      confirmation: null,
    },
    context.signal,
  );
  expect(resultOf(outcome)["instruction"]).toContain("Continue your work");
  expect(resultOf(outcome)).not.toHaveProperty("confirmed");
  await run(AGENT_ASK_TOOL, { questions: [question] });
  expect(interactions.ask).toHaveBeenLastCalledWith(
    expect.objectContaining({ timeoutMinutes: 15 }),
    context.signal,
  );
});

it("reports an expired plain question and a cancelled round", async () => {
  const { interactions, run } = setup();
  interactions.ask.mockResolvedValueOnce({
    status: "expired",
    questionId: "q",
  });
  expect(
    resultOf(await run(AGENT_ASK_TOOL, { questions: [question] }))[
      "instruction"
    ],
  ).toContain("decided without an answer");
  interactions.ask.mockResolvedValueOnce({
    status: "cancelled",
    questionId: "q",
  });
  expect(
    resultOf(await run(AGENT_ASK_TOOL, { questions: [question] }))[
      "instruction"
    ],
  ).toBe("Your round ended.");
});

it("rejects a confirmation with several or multiple-choice questions", async () => {
  const { run } = setup();
  await expect(
    run(AGENT_ASK_TOOL, { questions: [question, question], confirms }),
  ).resolves.toMatchObject({ error: "INVALID_REQUEST" });
  await expect(
    run(AGENT_ASK_TOOL, {
      questions: [{ ...question, multiple: true }],
      confirms,
    }),
  ).resolves.toMatchObject({ error: "INVALID_REQUEST" });
});

it("refuses a confirmation nothing is held for", async () => {
  const { interactions, run } = setup({ isHeld: false });
  await expect(
    run(AGENT_ASK_TOOL, { questions: [question], confirms }),
  ).resolves.toMatchObject({ error: "NOT_HELD" });
  expect(interactions.ask).not.toHaveBeenCalled();
});

it("grants the held call when the recommended option is chosen", async () => {
  const { approvals, run } = setup({ turnId: "turn-1" });
  const outcome = await run(AGENT_ASK_TOOL, {
    questions: [question],
    confirms,
  });
  expect(approvals.grant).toHaveBeenCalledWith(
    { operation: "tasks.delete", parameters: { id: "1" } },
    context,
    "turn-1",
  );
  expect(resultOf(outcome)).toMatchObject({ confirmed: true });
  expect(resultOf(outcome)["instruction"]).toContain("approved the step");
});

it("falls back to the run id and declines without grant", async () => {
  const { approvals, interactions, run } = setup();
  await run(AGENT_ASK_TOOL, { questions: [question], confirms });
  expect(approvals.grant).toHaveBeenCalledWith(
    expect.anything(),
    context,
    "run-1",
  );
  for (const outcome of [answered(false), answered(true, "rather not")]) {
    interactions.ask.mockResolvedValueOnce(outcome);
    const result = resultOf(
      await run(AGENT_ASK_TOOL, { questions: [question], confirms }),
    );
    expect(result).toMatchObject({ confirmed: false });
    expect(result["instruction"]).toContain("did not approve");
  }
  interactions.ask.mockResolvedValueOnce({
    status: "expired",
    questionId: "q",
  });
  const expired = await run(AGENT_ASK_TOOL, {
    questions: [question],
    confirms,
  });
  expect(resultOf(expired)["instruction"]).toContain("not confirmed");
});

it("treats an answered outcome without answers as not approving", async () => {
  const { interactions, run } = setup();
  interactions.ask.mockResolvedValueOnce({
    status: "answered",
    questionId: "q",
    answeredBy: "Ann",
    answers: [],
  });
  const outcome = await run(AGENT_ASK_TOOL, {
    questions: [question],
    confirms,
  });
  expect(resultOf(outcome)).toMatchObject({ confirmed: false });
});

it("settles the confirmation as declined when asking fails", async () => {
  const { approvals, interactions, run } = setup();
  interactions.ask.mockRejectedValueOnce(new ConversationError("too_long"));
  await expect(
    run(AGENT_ASK_TOOL, { questions: [question], confirms }),
  ).resolves.toMatchObject({ error: "INVALID_REQUEST" });
  expect(approvals.grant).not.toHaveBeenCalled();
  interactions.ask.mockRejectedValueOnce(new Error("boom"));
  await expect(run(AGENT_ASK_TOOL, { questions: [question] })).rejects.toThrow(
    "boom",
  );
});

it("delegates ticket archive confirmations to the archive guard", async () => {
  const claim = vi.fn((isApproved: boolean) => isApproved);
  const { archiveConfirmations, approvals, run } = setup({
    archive: true,
    claim,
  });
  const archive = { tool: "ticket.archive", parameters: { id: "1" } };
  const outcome = await run(AGENT_ASK_TOOL, {
    questions: [question],
    confirms: archive,
  });
  expect(archiveConfirmations.claimQuestion).toHaveBeenCalled();
  expect(approvals.isHeld).not.toHaveBeenCalled();
  expect(resultOf(outcome)).toMatchObject({ confirmed: true });
});
