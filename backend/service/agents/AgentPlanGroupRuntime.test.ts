import { expect, it } from "vitest";

import { AgentPlanValidationError } from "@/backend/error/AgentPlanValidationError";

import {
  groupRuntimeFields,
  requireCompatibleFields,
  validateGroupRuntimes,
} from "./AgentPlanGroupRuntime";

import type { AgentPlanGroup } from "@/definition/AgentPlanGroup";
import type { AgentPlanStepSnapshot } from "./AgentPlanSnapshot";

function isStep(value: unknown): value is AgentPlanStepSnapshot {
  return typeof value === "object" && value !== null;
}

function isGroup(value: unknown): value is AgentPlanGroup {
  return typeof value === "object" && value !== null;
}

function stepOf(
  provider: string,
  extra: object = {},
  run?: object,
): AgentPlanStepSnapshot {
  const value: unknown = {
    step: { id: `${provider}-step` },
    provider,
    connectionId: "connection",
    model: "model",
    reasoningEffort: "high",
    template: { run },
    prepared: {
      directory: { id: "dir", path: "/dir", directoryIdentity: "identity" },
      workspace: { id: "plan", path: "/plan", directoryIdentity: "plan-id" },
    },
    ...extra,
  };
  if (!isStep(value)) throw new Error("fixture");
  return value;
}

function groupOf(...ids: readonly string[]): AgentPlanGroup {
  const value: unknown = {
    id: "group",
    steps: ids.map((id) => ({ id, type: "agent" })),
  };
  if (!isGroup(value)) throw new Error("fixture");
  return value;
}

const yolo = {
  access: "yolo",
  shell: true,
  web: false,
  timeoutMinutes: 0,
  browser: true,
};

it("describes the resolved fields of an OpenCode style session", () => {
  const fields = groupRuntimeFields(stepOf("opencode"));
  expect(fields).toMatchObject({
    "provider/adapter": "opencode",
    connectionId: "connection",
    model: "model",
    reasoningEffort: "high",
    workspace: "dir",
    directory: "/dir",
    directoryIdentity: "identity",
    sandbox: "bubblewrap",
    access: "read_only",
  });
  expect(groupRuntimeFields(stepOf("openrouter"))["provider/adapter"]).toBe(
    "openrouter",
  );
});

it("describes Claude Code and Codex sessions with their own profile", () => {
  const claude = groupRuntimeFields(stepOf("claude_code", {}, yolo));
  const codex = groupRuntimeFields(stepOf("codex_cli", {}, yolo));
  expect(claude.access).toBe("yolo");
  expect(JSON.parse(claude.tools)).toMatchObject({ browser: true });
  expect(JSON.parse(codex.tools)).toHaveProperty("configuration");
  expect(claude.sandbox).not.toBe(codex.sandbox);
});

it("falls back to empty fields without a connection, effort or directory", () => {
  const fields = groupRuntimeFields(
    stepOf("codex_cli", {
      connectionId: undefined,
      reasoningEffort: null,
      prepared: { directory: null, workspace: null },
    }),
  );
  expect(fields).toMatchObject({
    connectionId: "",
    reasoningEffort: "adapter-default",
  });
});

it("reports no directory for a provider outside ACP", () => {
  const fields = groupRuntimeFields(
    stepOf("openai", { prepared: { directory: null, workspace: null } }),
  );
  expect(fields).toMatchObject({
    workspace: "",
    directory: "",
    directoryIdentity: "",
  });
});

it("accepts groups whose members agree", () => {
  const a = stepOf("codex_cli", { step: { id: "a" } });
  const b = stepOf("codex_cli", { step: { id: "b" } });
  expect(() =>
    validateGroupRuntimes([groupOf("a", "b")], [a, b]),
  ).not.toThrow();
});

it("rejects a missing member, a provider without ACP and a conflicting field", () => {
  const a = stepOf("codex_cli", { step: { id: "a" } });
  expect(() => validateGroupRuntimes([groupOf("a", "gone")], [a])).toThrow(
    AgentPlanValidationError,
  );
  expect(() =>
    validateGroupRuntimes(
      [groupOf("x")],
      [stepOf("openai", { step: { id: "x" } })],
    ),
  ).toThrow(AgentPlanValidationError);
  const other = stepOf("codex_cli", { step: { id: "b" }, model: "other" });
  expect(() => validateGroupRuntimes([groupOf("a", "b")], [a, other])).toThrow(
    AgentPlanValidationError,
  );
});

it("names the reason of the first conflicting field", () => {
  const fields = { "provider/adapter": "codex_cli", model: "a" };
  expect(() => requireCompatibleFields("n", fields, null)).not.toThrow();
  expect(() => requireCompatibleFields("n", fields, fields)).not.toThrow();
  expect(() =>
    requireCompatibleFields("n", fields, { ...fields, model: "b" }),
  ).toThrow(
    expect.objectContaining({
      issues: [{ nodeId: "n", port: "model", reason: "groupConfiguration" }],
    }),
  );
  expect(() =>
    requireCompatibleFields("n", fields, {
      ...fields,
      "provider/adapter": "opencode",
    }),
  ).toThrow(
    expect.objectContaining({
      issues: [
        { nodeId: "n", port: "provider/adapter", reason: "groupProvider" },
      ],
    }),
  );
});
