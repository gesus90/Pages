import { expect, it, vi } from "vitest";

import { scanAgentPlaceholders } from "@/definition/AgentParameters";

import { bindAgentParameters } from "./AgentParameterBinding";

vi.mock("@/definition/AgentParameters", async (importOriginal) => {
  const original = await importOriginal<{
    scanAgentPlaceholders: typeof scanAgentPlaceholders;
  }>();
  return {
    ...original,
    scanAgentPlaceholders: vi.fn(original.scanAgentPlaceholders),
  };
});

it("never sends a placeholder that no replacement covers", async () => {
  const real = vi.mocked(scanAgentPlaceholders).getMockImplementation();
  const scan = vi.mocked(scanAgentPlaceholders);
  scan.mockImplementationOnce(real ?? scanAgentPlaceholders);
  scan.mockImplementationOnce(real ?? scanAgentPlaceholders);
  scan.mockReturnValueOnce({
    placeholders: [
      { name: "ghost", type: "text", property: "text", start: 0, end: 9 },
    ],
    hasUnsupportedRunNotes: false,
    hasInvalidSyntax: false,
  });
  await expect(
    bindAgentParameters(
      { markdown: "plain", parameters: [], directoryParameter: null },
      {},
      {
        workspace: async () => ({ path: "/work" }),
        wiki: async () => ({ markdown: "", link: "", version: "" }),
      },
    ),
  ).rejects.toMatchObject({ code: "plan_placeholder_unresolved" });
});
