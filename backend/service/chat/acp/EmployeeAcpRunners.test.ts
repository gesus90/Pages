import { expect, it } from "vitest";

import { employeeAcpRunner, employeeRunMode } from "./EmployeeAcpRunners";

import type { McpServer } from "@agentclientprotocol/sdk";
import type { ResolvedAgentAssignment } from "@/backend/service/agents/AgentAssignmentResolution";
import type { AgentEmployeeAccess } from "@/definition/AgentEmployee";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

function assignmentOf(provider: string): ResolvedAgentAssignment {
  return doubleOf<ResolvedAgentAssignment>({
    connection: { id: "c1", provider },
    model: "m",
    reasoningEffort: null,
  });
}

const hostServers: readonly McpServer[] = [
  doubleOf<McpServer>({ name: "github", type: "http", url: "u", headers: [] }),
];

it("maps an access level to its run mode", () => {
  expect(employeeRunMode("yolo")).toBe("yolo");
  expect(employeeRunMode("read_only")).toBe("read_only");
});

it("refuses the earlier workspace access", () => {
  const legacy = doubleOf<AgentEmployeeAccess>("workspace");
  expect(() => employeeRunMode(legacy)).toThrow(
    expect.objectContaining({ code: "accessModeRequired" }),
  );
});

it("builds a read only runner without host servers or bridge", () => {
  const runner = employeeAcpRunner(
    assignmentOf("claude_code"),
    "read_only",
    hostServers,
  );

  expect(runner.canResumeSession).toBe(true);
  expect(runner.hasBridgeMcp).toBe(false);
  expect(runner.hostMcpServers).toEqual([]);
  expect(runner.profile).toContain("employee-claude_code-read_only");
  expect(runner.runOptions(assignmentOf("claude_code")).access).toBe(
    "read_only",
  );
});

it("gives a YOLO session the host servers and the bridge", () => {
  const runner = employeeAcpRunner(
    assignmentOf("codex_cli"),
    "yolo",
    hostServers,
  );

  expect(runner.hasBridgeMcp).toBe(true);
  expect(runner.hostMcpServers).toEqual(hostServers);
});

it("uses the bridge of Antigravity in every mode", () => {
  expect(
    employeeAcpRunner(assignmentOf("antigravity"), "read_only").hasBridgeMcp,
  ).toBe(true);
});

it("never uses the bridge of Claude Code, even in YOLO", () => {
  expect(
    employeeAcpRunner(assignmentOf("claude_code"), "yolo").hasBridgeMcp,
  ).toBe(false);
});

it("defaults to no host servers", () => {
  expect(
    employeeAcpRunner(assignmentOf("opencode"), "yolo").hostMcpServers,
  ).toEqual([]);
});
