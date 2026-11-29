import { expect, it } from "vitest";

import {
  AGENT_TOOLKIT_TOOLS,
  classifyBridgeTool,
  isBridgeToolAllowed,
} from "./AgentToolkitCatalog";

import type { AgentToolPolicy } from "@/definition/AgentToolGroups";

function policyOf(
  mode: "off" | "read" | "full",
  overrides: Partial<AgentToolPolicy> = {},
): AgentToolPolicy {
  return {
    shell: mode,
    files: mode,
    web: mode,
    browser: mode,
    pages: mode,
    chat: mode,
    ...overrides,
  };
}

it("lists the shell, file and web tools of the toolkit", () => {
  const ids = AGENT_TOOLKIT_TOOLS.map((tool) => tool.id);

  expect(ids).toContain("web_abrufen");
  expect(ids).toContain("datei_schreiben");
  expect(new Set(ids).size).toBe(ids.length);
});

it("classifies the own tools by their definition", () => {
  expect(classifyBridgeTool("datei_schreiben")).toEqual({
    group: "files",
    isWrite: true,
  });
  expect(classifyBridgeTool("web_suchen")).toEqual({
    group: "web",
    isWrite: false,
  });
});

it("classifies chat, browser and Pages tools", () => {
  expect(classifyBridgeTool("memory_search")).toEqual({
    group: "chat",
    isWrite: false,
  });
  expect(classifyBridgeTool("browser_observe")).toEqual({
    group: "browser",
    isWrite: false,
  });
  expect(classifyBridgeTool("browser_click")).toEqual({
    group: "browser",
    isWrite: true,
  });
  expect(classifyBridgeTool("calendar_event_create")).toEqual({
    group: "pages",
    isWrite: true,
  });
  expect(classifyBridgeTool("tickets_search")).toEqual({
    group: "pages",
    isWrite: false,
  });
});

it("offers nothing of a group that is off", () => {
  expect(isBridgeToolAllowed(policyOf("off"), "web_suchen")).toBe(false);
});

it("offers only reading tools of a group in read mode", () => {
  expect(isBridgeToolAllowed(policyOf("read"), "web_suchen")).toBe(true);
  expect(isBridgeToolAllowed(policyOf("read"), "datei_schreiben")).toBe(false);
});

it("offers every tool of a group in full mode", () => {
  expect(isBridgeToolAllowed(policyOf("full"), "datei_schreiben")).toBe(true);
});
