import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { GLOBAL_CONNECTION_SCOPE } from "@/definition/AgentConnectionScope";

import {
  readAgentConnectionScope,
  readClaudePriceModels,
  readOpenCodePriceMapping,
  validateAgentInput,
} from "./AgentConnectionValidation";

import type { AgentConnectionInput } from "@/definition/AgentConnection";

function codeOf(work: () => unknown): string {
  try {
    work();
  } catch (error: unknown) {
    if (error instanceof AgentError) return error.code;
    throw error;
  }
  return "none";
}

describe("readOpenCodePriceMapping", () => {
  it("keeps an omitted mapping omitted", () => {
    expect(readOpenCodePriceMapping(undefined, "opencode")).toBeUndefined();
  });

  it("accepts bounded provider-qualified model IDs", () => {
    expect(
      readOpenCodePriceMapping({ "a/model": "b/router" }, "opencode"),
    ).toEqual({ "a/model": "b/router" });
  });

  it("refuses other providers, shapes, sizes and IDs", () => {
    const tooMany = Object.fromEntries(
      Array.from({ length: 101 }, (_, index) => [`a/m${index}`, "b/r"]),
    );
    expect(codeOf(() => readOpenCodePriceMapping({}, "openai"))).toBe(
      "opencode_price_mapping_invalid",
    );
    for (const input of [null, [], "text", tooMany, { model: "b/r" }])
      expect(codeOf(() => readOpenCodePriceMapping(input, "opencode"))).toBe(
        "opencode_price_mapping_invalid",
      );
    for (const input of [{ "a/m": "router" }, { "a/m": "bad id" }])
      expect(codeOf(() => readOpenCodePriceMapping(input, "opencode"))).toBe(
        "opencode_price_mapping_invalid",
      );
  });
});

describe("validateAgentInput", () => {
  const base: AgentConnectionInput = { name: " Name ", provider: "openai" };

  it("trims the name and turns blank optional fields into null", () => {
    expect(validateAgentInput(base, "openai")).toEqual({
      name: "Name",
      apiKey: null,
      testModel: null,
      reasoningEffort: null,
    });
  });

  it("keeps a valid key, model and effort", () => {
    expect(
      validateAgentInput(
        { ...base, apiKey: "key", testModel: "m", reasoningEffort: "high" },
        "openai",
      ),
    ).toEqual({
      name: "Name",
      apiKey: "key",
      testModel: "m",
      reasoningEffort: "high",
    });
  });

  it("refuses invalid fields", () => {
    expect(
      codeOf(() => validateAgentInput({ ...base, name: " " }, "openai")),
    ).toBe("name_required");
    expect(
      codeOf(() =>
        validateAgentInput({ ...base, name: "x".repeat(81) }, "openai"),
      ),
    ).toBe("name_too_long");
    for (const apiKey of ["a b", "x".repeat(513)])
      expect(
        codeOf(() => validateAgentInput({ ...base, apiKey }, "openai")),
      ).toBe("api_key_invalid_format");
    expect(
      codeOf(() => validateAgentInput({ ...base, apiKey: "key" }, "codex_cli")),
    ).toBe("api_key_invalid_format");
    for (const testModel of ["a b", "x".repeat(201)])
      expect(
        codeOf(() => validateAgentInput({ ...base, testModel }, "openai")),
      ).toBe("test_model_invalid");
    expect(
      codeOf(() =>
        validateAgentInput({ ...base, reasoningEffort: "Bad Value" }, "openai"),
      ),
    ).toBe("reasoning_effort_invalid");
  });
});

describe("readAgentConnectionScope", () => {
  it("accepts a global scope without targets", () => {
    expect(readAgentConnectionScope({ mode: "global" })).toBe(
      GLOBAL_CONNECTION_SCOPE,
    );
  });

  it("trims and de-duplicates restricted targets", () => {
    expect(
      readAgentConnectionScope({
        mode: "restricted",
        targets: [
          { kind: "group", targetId: " g " },
          { kind: "group", targetId: "g" },
          { kind: "person", targetId: "g" },
        ],
      }),
    ).toEqual({
      mode: "restricted",
      targets: [
        { kind: "group", targetId: "g" },
        { kind: "person", targetId: "g" },
      ],
    });
  });

  it("refuses invalid scopes", () => {
    const person = { kind: "person", targetId: "p" };
    const invalid: unknown[] = [
      null,
      { mode: "other" },
      { mode: "global", targets: [person] },
      { mode: "restricted" },
      { mode: "restricted", targets: [] },
      { mode: "restricted", targets: "text" },
      {
        mode: "restricted",
        targets: Array.from({ length: 201 }, () => person),
      },
      { mode: "restricted", targets: [{ kind: "bad", targetId: "p" }] },
      { mode: "restricted", targets: [{ kind: "person" }] },
      { mode: "restricted", targets: [{ kind: "person", targetId: " " }] },
      {
        mode: "restricted",
        targets: [{ kind: "person", targetId: "x".repeat(101) }],
      },
      {
        mode: "restricted",
        targets: [{ kind: "person", targetId: "a\u0001" }],
      },
    ];
    for (const input of invalid)
      expect(codeOf(() => readAgentConnectionScope(input))).toBe(
        "connection_scope_invalid",
      );
  });
});

describe("readClaudePriceModels", () => {
  it("keeps an omitted mapping omitted", () => {
    expect(readClaudePriceModels(undefined, "claude_code")).toBeUndefined();
  });

  it("accepts explicit Anthropic catalog IDs", () => {
    expect(
      readClaudePriceModels({ sonnet: "anthropic/claude-x" }, "claude_code"),
    ).toEqual({ sonnet: "anthropic/claude-x" });
  });

  it("refuses other providers and malformed mappings", () => {
    expect(codeOf(() => readClaudePriceModels({}, "openai"))).toBe(
      "test_model_invalid",
    );
    expect(
      codeOf(() => readClaudePriceModels({ sonnet: "other" }, "claude_code")),
    ).toBe("test_model_invalid");
  });
});
