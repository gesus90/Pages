import { describe, expect, it } from "vitest";

import {
  AGENT_TOOL_REGISTRY,
  agentToolDefinition,
  agentToolPair,
  isAgentToolInstallable,
  isAgentToolVersionSupported,
  isArchiveRelease,
  isOfficialArchiveUrl,
  pairedCli,
  providerToolIds,
  toolProvider,
} from "./AgentToolRegistry";

import type { AgentToolId } from "@/definition/AgentTools";

describe("agentToolDefinition", () => {
  it("resolves every registry entry by its ID", () => {
    for (const tool of AGENT_TOOL_REGISTRY)
      expect(agentToolDefinition(tool.id)).toBe(tool);
  });

  it("refuses an ID outside the registry", () => {
    expect(() => agentToolDefinition("unknown" as AgentToolId)).toThrow(
      "Unknown agent tool",
    );
  });
});

describe("providerToolIds and toolProvider", () => {
  it("names the prerequisites of each provider", () => {
    expect(providerToolIds("codex_cli")).toEqual(["codex", "codex_acp"]);
    expect(providerToolIds("claude_code")).toEqual(["claude", "claude_acp"]);
    expect(providerToolIds("openrouter")).toEqual(["opencode"]);
    expect(providerToolIds("opencode")).toEqual(["opencode"]);
    expect(providerToolIds("antigravity")).toEqual(["antigravity_acp"]);
  });

  it("finds the provider that starts a tool, or none", () => {
    expect(toolProvider("codex_acp")).toBe("codex_cli");
    expect(toolProvider("claude")).toBe("claude_code");
    expect(toolProvider("opencode")).toBe("opencode");
    expect(toolProvider("antigravity_acp")).toBe("antigravity");
    expect(toolProvider("node")).toBeNull();
  });
});

describe("pairedCli and agentToolPair", () => {
  it("maps an adapter to its CLI and a CLI to itself", () => {
    const adapter = agentToolDefinition("codex_acp");
    const cli = agentToolDefinition("codex");
    expect(pairedCli(adapter)).toBe(cli);
    expect(pairedCli(cli)).toBe(cli);
  });

  it("returns the pair of a CLI with an adapter and null otherwise", () => {
    const pair = agentToolPair(agentToolDefinition("claude_acp"));
    expect(pair?.cli.id).toBe("claude");
    expect(pair?.adapter.id).toBe("claude_acp");
    expect(agentToolPair(agentToolDefinition("node"))).toBeNull();
  });
});

describe("isAgentToolVersionSupported", () => {
  it("accepts a stable version at or above the minimum", () => {
    const codex = agentToolDefinition("codex");
    expect(isAgentToolVersionSupported(codex, "0.160.0")).toBe(true);
    expect(isAgentToolVersionSupported(codex, "0.159.9")).toBe(false);
  });

  it("requires the exact reviewed version without a minimum", () => {
    const mcp = agentToolDefinition("playwright_mcp");
    expect(isAgentToolVersionSupported(mcp, "0.0.83")).toBe(true);
    expect(isAgentToolVersionSupported(mcp, "0.0.84")).toBe(false);
  });
});

describe("isAgentToolInstallable and isArchiveRelease", () => {
  it("accepts packages, browsers and archive releases", () => {
    expect(isAgentToolInstallable(agentToolDefinition("codex"))).toBe(true);
    expect(isAgentToolInstallable(agentToolDefinition("chromium"))).toBe(true);
    expect(isAgentToolInstallable(agentToolDefinition("node"))).toBe(true);
    expect(isAgentToolInstallable(agentToolDefinition("bubblewrap"))).toBe(
      false,
    );
  });

  it("recognizes archive sources only", () => {
    expect(isArchiveRelease(agentToolDefinition("node"))).toBe(true);
    expect(isArchiveRelease(agentToolDefinition("python"))).toBe(true);
    expect(isArchiveRelease(agentToolDefinition("antigravity_acp"))).toBe(true);
    expect(isArchiveRelease(agentToolDefinition("codex"))).toBe(false);
    expect(isArchiveRelease(agentToolDefinition("chromium"))).toBe(false);
  });
});

describe("isOfficialArchiveUrl", () => {
  const node = agentToolDefinition("node");
  const agy = agentToolDefinition("antigravity_acp");

  it("expects no address for an npm package or a tool without a source", () => {
    expect(isOfficialArchiveUrl(agentToolDefinition("codex"), null)).toBe(true);
    expect(
      isOfficialArchiveUrl(agentToolDefinition("codex"), "https://x.test/a"),
    ).toBe(false);
    expect(isOfficialArchiveUrl(agentToolDefinition("chromium"), null)).toBe(
      true,
    );
  });

  it("rejects a missing or malformed address of an archive source", () => {
    expect(isOfficialArchiveUrl(node, null)).toBe(false);
    expect(isOfficialArchiveUrl(node, "not a url")).toBe(false);
  });

  it("accepts addresses inside the official folder", () => {
    expect(
      isOfficialArchiveUrl(node, "https://nodejs.org/dist/v24.1.0/node.tar.xz"),
    ).toBe(true);
    expect(
      isOfficialArchiveUrl(
        agy,
        "https://github.com/google-antigravity/antigravity-cli/releases/download/v1/a.tar.gz",
      ),
    ).toBe(true);
  });

  it("rejects foreign hosts and addresses not in normal form", () => {
    expect(isOfficialArchiveUrl(node, "https://evil.test/dist/a.tar.xz")).toBe(
      false,
    );
    expect(
      isOfficialArchiveUrl(node, "https://nodejs.org/dist/../evil/a.tar.xz"),
    ).toBe(false);
  });
});
