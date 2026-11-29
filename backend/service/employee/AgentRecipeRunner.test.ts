import { expect, it, vi } from "vitest";

import { runRecipe } from "./AgentRecipeRunner";

import type { StoredAgentRecipe } from "@/backend/database/repositories/employee/AgentRecipeRepository";
import type { AgentRecipeStepRunner } from "@/definition/AgentDreaming";

type Call = Awaited<ReturnType<AgentRecipeStepRunner["call"]>>;

function recipe(
  steps: { tool: string; input: unknown }[],
  names: string[] = [],
): StoredAgentRecipe {
  return {
    parameters: names.map((name) => ({ name })),
    steps,
  } as unknown as StoredAgentRecipe;
}

function runnerOf(
  calls: Call[],
  offers: AgentRecipeStepRunner["offers"] = () => "ok",
): { runner: AgentRecipeStepRunner; call: ReturnType<typeof vi.fn> } {
  const call = vi.fn();
  for (const outcome of calls) call.mockResolvedValueOnce(outcome);
  return { runner: { offers, call }, call };
}

it("reports missing parameters", async () => {
  const { runner } = runnerOf([]);

  expect(await runRecipe(recipe([], ["a", "b"]), { a: 1 }, runner)).toEqual({
    status: "missing",
    parameters: ["b"],
  });
});

it("runs the steps and passes results on", async () => {
  const { runner, call } = runnerOf([
    { isOk: true, result: '{"id":"x1"}' },
    { isOk: true, result: "plain text" },
  ]);
  const flow = recipe(
    [
      { tool: "one", input: { name: "{{who}}" } },
      { tool: "two", input: { ref: "{{1.id}}" } },
    ],
    ["who"],
  );

  const outcome = await runRecipe(flow, { who: "Olaf" }, runner);

  expect(call).toHaveBeenNthCalledWith(1, "one", { name: "Olaf" });
  expect(call).toHaveBeenNthCalledWith(2, "two", { ref: "x1" });
  expect(outcome).toEqual({
    status: "done",
    steps: [
      { nr: 1, werkzeug: "one", ok: true, kurz: '{"id":"x1"}' },
      { nr: 2, werkzeug: "two", ok: true, kurz: "plain text" },
    ],
    result: "plain text",
  });
});

it("cuts long results", async () => {
  const { runner } = runnerOf([{ isOk: true, result: "x".repeat(7000) }]);

  const outcome = await runRecipe(
    recipe([{ tool: "t", input: {} }]),
    {},
    runner,
  );

  expect(outcome).toMatchObject({
    status: "done",
    steps: [{ kurz: `${"x".repeat(200)} […]` }],
  });
  expect((outcome as { result: string }).result).toBe(
    `${"x".repeat(6000)} […]`,
  );
});

it("stops where a confirmation is needed", async () => {
  const offeredConfirmation = runnerOf([], () => "confirmation");
  const carried = runnerOf([]);
  const required = runnerOf([
    { isOk: false, error: "CONFIRMATION_REQUIRED", result: null },
  ]);

  expect(
    await runRecipe(
      recipe([{ tool: "agents_delete", input: {} }]),
      {},
      offeredConfirmation.runner,
    ),
  ).toEqual({
    status: "confirmation",
    steps: [],
    step: 1,
    tool: "agents_delete",
  });
  expect(
    await runRecipe(
      recipe([{ tool: "t", input: { Confirm: true } }]),
      {},
      carried.runner,
    ),
  ).toMatchObject({ status: "confirmation" });
  expect(
    await runRecipe(recipe([{ tool: "t", input: {} }]), {}, required.runner),
  ).toMatchObject({ status: "confirmation", step: 1 });
  expect(carried.call).not.toHaveBeenCalled();
});

it("fails on a tool error", async () => {
  const { runner } = runnerOf([{ isOk: false, error: "BOOM", result: null }]);

  expect(
    await runRecipe(recipe([{ tool: "t", input: {} }]), {}, runner),
  ).toEqual({
    status: "failed",
    steps: [{ nr: 1, werkzeug: "t", ok: false, kurz: "BOOM" }],
    step: 1,
    tool: "t",
    error: "BOOM",
  });
});

it("fails for unknown tools and missing values without calling", async () => {
  const unknown = runnerOf([], () => "unknown");
  const missing = runnerOf([]);

  expect(
    await runRecipe(recipe([{ tool: "t", input: {} }]), {}, unknown.runner),
  ).toMatchObject({ error: "TOOL_UNAVAILABLE" });
  expect(
    await runRecipe(
      recipe([{ tool: "t", input: { a: "{{9.x}}" } }]),
      {},
      missing.runner,
    ),
  ).toMatchObject({ error: "MISSING_VALUE" });
  expect(unknown.call).not.toHaveBeenCalled();
  expect(missing.call).not.toHaveBeenCalled();
});

it("fails for inputs that are no object", async () => {
  for (const value of [null, ["a"], "text"]) {
    const { runner, call } = runnerOf([]);

    const outcome = await runRecipe(
      recipe([{ tool: "t", input: "{{p}}" }], ["p"]),
      { p: value },
      runner,
    );

    expect(outcome).toMatchObject({ status: "failed", error: "MISSING_VALUE" });
    expect(call).not.toHaveBeenCalled();
  }
});

it("fails for a step that vanishes", async () => {
  const steps = [{ tool: "t", input: {} }];
  const flow = recipe(steps);
  let reads = 0;
  Object.defineProperty(steps, 0, {
    get: () => (reads++ === 0 ? { tool: "t", input: {} } : undefined),
  });
  const { runner } = runnerOf([]);

  expect(await runRecipe(flow, {}, runner)).toMatchObject({
    status: "failed",
    error: "MISSING_VALUE",
  });
});

it("passes on unexpected errors", async () => {
  const failing = {
    get name(): string {
      throw new Error("getter");
    },
  };
  const unparsable = runnerOf([
    { isOk: true, result: Symbol("x") as unknown as string },
  ]);

  await expect(
    runRecipe(recipe([{ tool: "t", input: failing }]), {}, runnerOf([]).runner),
  ).rejects.toThrow("getter");
  await expect(
    runRecipe(recipe([{ tool: "t", input: {} }]), {}, unparsable.runner),
  ).rejects.toThrow(TypeError);
});
