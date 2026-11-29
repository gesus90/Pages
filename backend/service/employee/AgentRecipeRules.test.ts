import { afterEach, expect, it, vi } from "vitest";

import {
  RECIPE_INPUT_SCHEMA,
  RecipeValueError,
  carriesConfirmation,
  checkRecipeDraft,
  classifyRecipeTool,
  fillPlaceholders,
  recipeName,
} from "./AgentRecipeRules";

import type {
  AgentRecipeCheckContext,
  AgentRecipeDraft,
} from "./AgentRecipeRules";

afterEach(() => {
  vi.restoreAllMocks();
});

const context: AgentRecipeCheckContext = {
  today: "2026-01-01",
  strength: 2,
  knownTools: null,
};

const flow: AgentRecipeDraft = {
  name: "Tickets prüfen",
  kind: "flow",
  summary: "Checks tickets",
  steps: [{ tool: "tickets_list", input: { q: "{{topic}}" } }],
  parameters: [{ name: "topic", description: "The topic" }],
};

function reasonOf(
  draft: AgentRecipeDraft,
  checkContext: AgentRecipeCheckContext = context,
): string | undefined {
  const result = checkRecipeDraft(draft, checkContext);
  return result.isValid ? undefined : result.reason;
}

it("spells recipe names", () => {
  expect(recipeName("  Größe Übung!  ")).toBe("groesse-uebung");
  expect(recipeName("a")).toBeNull();
  expect(recipeName("---")).toBeNull();
  expect(recipeName("x".repeat(39) + "--y")).toBe("x".repeat(39));
});

it("classifies tools", () => {
  expect(classifyRecipeTool("rezept")).toBe("unusable");
  expect(classifyRecipeTool("bad name")).toBe("unusable");
  expect(classifyRecipeTool("agents_delete")).toBe("confirmation");
  expect(classifyRecipeTool("agents_deleted_list")).toBe("ok");
});

it("detects confirmation fields", () => {
  expect(carriesConfirmation({ Confirm: true })).toBe(true);
  expect(carriesConfirmation({ name: "x" })).toBe(false);
});

it("accepts a flow recipe", () => {
  const result = checkRecipeDraft(
    {
      ...flow,
      keywords: ["Alpha", " alpha ", "", "Beta"],
      evidence: "chat",
      steps: [
        { tool: "tickets_list", input: { q: "{{topic}}" }, note: " note " },
        { tool: " wiki_read ", input: { a: ["{{1}}", { b: "{{1.id}}" }, 3] } },
      ],
    },
    { ...context, knownTools: new Set(["tickets_list", "wiki_read"]) },
  );

  expect(result).toEqual({
    isValid: true,
    content: {
      name: "tickets-pruefen",
      summary: "Checks tickets",
      keywords: ["alpha", "beta"],
      evidence: "chat",
      confirmedOn: "2026-01-01",
      strength: 2,
      kind: "flow",
      parameters: [{ name: "topic", description: "The topic" }],
      steps: [
        { tool: "tickets_list", input: { q: "{{topic}}" }, note: "note" },
        {
          tool: "wiki_read",
          input: { a: ["{{1}}", { b: "{{1.id}}" }, 3] },
          note: "",
        },
      ],
      body: "",
    },
  });
});

it("accepts a flow without parameters or keywords", () => {
  const result = checkRecipeDraft(
    {
      name: "plain",
      kind: "flow",
      summary: "s",
      steps: [{ tool: "a", input: {} }],
    },
    context,
  );

  expect(result.isValid).toBe(true);
});

it("rejects invalid drafts with a reason", () => {
  const step = { tool: "tickets_list", input: {} };
  const parameters = Array.from({ length: 9 }, (_, i) => ({
    name: `p${i}`,
    description: "d",
  }));

  expect(reasonOf({ ...flow, name: "!" })).toBe("name");
  expect(reasonOf({ ...flow, summary: "  " })).toBe("summary");
  expect(reasonOf({ ...flow, parameters })).toBe("tooManyParameters");
  expect(
    reasonOf({
      ...flow,
      parameters: [
        { name: "a", description: "" },
        { name: "a", description: "" },
      ],
    }),
  ).toBe("parameterName");
  expect(
    reasonOf({ ...flow, parameters: [{ name: "Bad", description: "" }] }),
  ).toBe("parameterName");
  expect(reasonOf({ ...flow, steps: undefined })).toBe("noSteps");
  expect(reasonOf({ ...flow, steps: Array(9).fill(step) })).toBe(
    "tooManySteps",
  );
  expect(reasonOf({ ...flow, steps: [{ tool: "rezept", input: {} }] })).toBe(
    "stepTool",
  );
  expect(reasonOf(flow, { ...context, knownTools: new Set(["other"]) })).toBe(
    "unknownTool",
  );
  expect(
    reasonOf({ ...flow, steps: [{ tool: "a", input: { confirm: true } }] }),
  ).toBe("stepConfirmation");
  expect(
    reasonOf({ ...flow, steps: [{ tool: "a", input: { x: "{{unknown}}" } }] }),
  ).toBe("placeholder");
  expect(
    reasonOf({ ...flow, steps: [{ tool: "a", input: { x: "{{1}}" } }] }),
  ).toBe("placeholder");
  expect(
    reasonOf({ ...flow, steps: [{ tool: "a", input: { x: "{{0}}" } }] }),
  ).toBe("placeholder");
});

it("accepts a knowledge recipe and cuts its guide", () => {
  const result = checkRecipeDraft(
    {
      name: "wissen",
      kind: "knowledge",
      summary: "s",
      body: ` ${"x".repeat(2_000)} `,
    },
    context,
  );

  expect(result.isValid && result.content.body).toHaveLength(1_500);
  expect(reasonOf({ name: "wissen", kind: "knowledge", summary: "s" })).toBe(
    "body",
  );
});

it("fills placeholders by type and inside text", () => {
  const values = {
    parameters: { topic: "wiki", count: 3 },
    results: [{ items: [{ id: "x" }], id: 7 }, "text"],
  };

  expect(fillPlaceholders("{{ count }}", values)).toBe(3);
  expect(fillPlaceholders("{{1.items.0.id}}", values)).toBe("x");
  expect(fillPlaceholders("{{2}}", values)).toBe("text");
  expect(fillPlaceholders("n={{count}} t={{topic}} r={{1.id}}", values)).toBe(
    "n=3 t=wiki r=7",
  );
  expect(fillPlaceholders({ a: ["{{topic}}", 5], b: null }, values)).toEqual({
    a: ["wiki", 5],
    b: null,
  });
  expect(fillPlaceholders(5, values)).toBe(5);
});

it("fails for placeholders without a value", () => {
  const values = { parameters: {}, results: ["text"] };

  expect(() => fillPlaceholders("{{missing}}", values)).toThrow(
    RecipeValueError,
  );
  expect(() => fillPlaceholders("a {{missing}}", values)).toThrow(
    "No value for {{missing}}",
  );
  expect(() => fillPlaceholders("{{3}}", values)).toThrow(RecipeValueError);
  expect(() => fillPlaceholders("{{1.a.b}}", values)).toThrow(RecipeValueError);
  expect(new RecipeValueError("p")).toMatchObject({
    name: "RecipeValueError",
    placeholder: "p",
  });
});

it("validates the input of the recipe tool", () => {
  expect(
    RECIPE_INPUT_SCHEMA.safeParse({ name: " a ", parameter: { x: 1 } }).data,
  ).toEqual({ name: "a", parameter: { x: 1 } });
  expect(RECIPE_INPUT_SCHEMA.safeParse({ other: 1 }).success).toBe(false);
});

it("keeps a letter without a spelling", () => {
  const replace = String.prototype.replace;
  vi.spyOn(String.prototype, "replace").mockImplementation(function (
    this: string,
    ...args: Parameters<typeof replace>
  ) {
    const [pattern, replacement] = args;
    if (
      pattern instanceof RegExp &&
      pattern.source === "[äöüß]" &&
      typeof replacement === "function"
    )
      return `${replacement("x", 0, this)}y`;
    return replace.apply(this, args);
  });

  expect(recipeName("abc")).toBe("xy");
});

it("reads a placeholder match without a capture as empty", () => {
  const matchAll = String.prototype.matchAll;
  vi.spyOn(String.prototype, "matchAll").mockImplementationOnce(() =>
    matchAll.call("{{}}", /\{\{\}\}/gu),
  );

  expect(reasonOf({ ...flow, steps: [{ tool: "a", input: { x: "t" } }] })).toBe(
    "placeholder",
  );
});
