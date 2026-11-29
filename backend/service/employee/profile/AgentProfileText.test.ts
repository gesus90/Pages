import { expect, it } from "vitest";

import {
  agentSpecialization,
  readableDocument,
  summarizeInstructions,
} from "./AgentProfileText";

it("summarizes the first paragraph without headings and markup", () => {
  const text =
    "# Title\n\n# Only heading\n\n**Bold** `code`\nsecond > line\n\nNext";

  expect(summarizeInstructions(text)).toBe("Bold code second line");
  expect(summarizeInstructions("  \n\n")).toBeNull();
});

it("shortens a long summary", () => {
  const summary = summarizeInstructions("a".repeat(300));

  expect(summary).toBe(`${"a".repeat(239)}…`);
  expect(summarizeInstructions("a".repeat(240))).toBe("a".repeat(240));
});

it("returns readable documents only when not empty", () => {
  expect(readableDocument("  \n")).toBeNull();
  expect(readableDocument("text")).toBe("text");
});

it("joins the opening and the responsibilities", () => {
  const text =
    "Opening text\n\n## Zuständig für\n- **Tickets**\n1. Wiki\n\n- blank\n\n## Other\n- skipped";

  expect(agentSpecialization(text, 200)).toBe(
    "Opening text · Tickets; Wiki; blank",
  );
});

it("handles documents without responsibilities or opening", () => {
  expect(agentSpecialization("Just text", 50)).toBe("Just text");
  expect(agentSpecialization("", 50)).toBe("");
  expect(agentSpecialization("# Focus\n- Only list", 50)).toBe(
    "- Only list · Only list",
  );
});

it("truncates at the limit", () => {
  expect(agentSpecialization("abcdefghij", 5)).toBe("abcd…");
});
