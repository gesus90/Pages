import { expect, it, vi } from "vitest";

import {
  chatMcpServers,
  isPicaAcpProvider,
  picaAcpRunner,
} from "./PicaAcpRunners";

import type { McpServer } from "@agentclientprotocol/sdk";
import type { ResolvedAgentAssignment } from "@/backend/service/agents/AgentAssignmentResolution";
import type { AgentRunOptions } from "@/definition/AgentConfiguration";
import type { AgentProviderId } from "@/definition/AgentConnection";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function assignmentOf(
  provider: string,
  run?: AgentRunOptions,
): ResolvedAgentAssignment {
  return doubleOf<ResolvedAgentAssignment>({
    connection: { id: "c1", provider },
    model: "m",
    reasoningEffort: null,
    ...(run ? { run } : {}),
  });
}

function serverOf(name: string): McpServer {
  return doubleOf<McpServer>({ name, type: "http", url: "u", headers: [] });
}

const yolo: AgentRunOptions = {
  access: "yolo",
  shell: true,
  web: true,
  timeoutMinutes: 5,
};

it("knows which providers Pica answers with", () => {
  expect(isPicaAcpProvider("codex_cli")).toBe(true);
  expect(isPicaAcpProvider("openai")).toBe(false);
});

it("refuses a provider without a chat adapter", () => {
  expect(() => picaAcpRunner(assignmentOf("openai"))).toThrow(
    expect.objectContaining({ code: "acpProviderUnsupported" }),
  );
});

it("runs Codex in read only mode without a deadline", () => {
  const runner = picaAcpRunner(assignmentOf("codex_cli"));
  expect(runner.profile).toBe("pica-chat-1");
  expect(runner.runOptions(assignmentOf("codex_cli", yolo)).access).toBe(
    "read_only",
  );
});

it.each(["claude_code", "opencode", "openrouter", "antigravity"] as const)(
  "takes the options of %s and refuses anything but read only",
  (provider) => {
    const runner = picaAcpRunner(assignmentOf(provider));
    expect(runner.provider).toBe(provider);
    expect(runner.runOptions(assignmentOf(provider)).access).toBe("read_only");
    expect(() => runner.runOptions(assignmentOf(provider, yolo))).toThrow(
      expect.objectContaining({ code: "acpPermissionModeUnsupported" }),
    );
  },
);

it("adds the bridge and the host servers without duplicates", () => {
  const bridge = vi.fn(() => [serverOf("pages-pica")]);
  const antigravity = picaAcpRunner(assignmentOf("antigravity"));
  const runner = { ...antigravity, hostMcpServers: [serverOf("github")] };

  expect(chatMcpServers(runner, bridge)).toEqual({
    mcpServers: [serverOf("pages-pica"), serverOf("github")],
  });
});

it("leaves the servers of the launch when there are none", () => {
  const bridge = vi.fn(() => [serverOf("pages-pica")]);
  const codex = picaAcpRunner(assignmentOf("codex_cli"));

  expect(chatMcpServers(codex, bridge)).toEqual({});
  expect(bridge).not.toHaveBeenCalled();
});

it("keeps the exported provider type usable", () => {
  const provider: AgentProviderId = "opencode";
  expect(isPicaAcpProvider(provider)).toBe(true);
});
