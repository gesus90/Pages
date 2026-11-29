import { expect, it, vi } from "vitest";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";

import {
  agentIdentity,
  answerModelOf,
  employeeAssignment,
  resolveAgentModel,
} from "./AgentEmployeeAssignments";

import type { StoredAgentEmployee } from "@/backend/database/repositories/employee/AgentEmployeeRepository";
import type { ResolvedAgentAssignment } from "../agents/AgentAssignmentResolution";
import type { AgentEmployeeSessionDependencies } from "./AgentEmployeeSessionTypes";

const mocks = vi.hoisted(() => ({ logged: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));

function employee(access: string): StoredAgentEmployee {
  return {
    userId: "agent",
    access,
    connectionId: "own",
    model: "own-model",
    reasoningEffort: "low",
  } as unknown as StoredAgentEmployee;
}

function assignment(
  overrides: Partial<ResolvedAgentAssignment> & { provider?: string },
): ResolvedAgentAssignment {
  return {
    model: "m",
    reasoningEffort: null,
    connection: { provider: overrides.provider ?? "anthropic" },
    ...overrides,
  } as unknown as ResolvedAgentAssignment;
}

function modelsOf(
  resolve: (input: unknown) => Promise<ResolvedAgentAssignment>,
): AgentEmployeeSessionDependencies["models"] {
  return {
    resolve: vi.fn(resolve),
  } as unknown as AgentEmployeeSessionDependencies["models"];
}

it("resolves the own model without an override", async () => {
  const models = modelsOf(() => Promise.resolve(assignment({ model: "own" })));

  const result = await resolveAgentModel(models, employee("yolo"), undefined);

  expect(result.model).toBe("own");
});

it("resolves the override and defaults its level to none", async () => {
  const resolve = vi.fn((input: unknown) =>
    Promise.resolve(assignment({ model: JSON.stringify(input) })),
  );
  const models = {
    resolve,
  } as unknown as AgentEmployeeSessionDependencies["models"];

  await resolveAgentModel(models, employee("read"), {
    connectionId: "c",
    model: "x",
  });

  expect(resolve).toHaveBeenCalledWith(
    expect.objectContaining({
      connectionId: "c",
      model: "x",
      reasoningEffort: null,
    }),
  );
});

it("falls back to the own model when the override is refused", async () => {
  const models = modelsOf((input) => {
    if (Reflect.get(input as object, "model") === "x")
      return Promise.reject(new AgentEmployeeError("modelNotAllowed"));
    return Promise.resolve(assignment({ model: "own" }));
  });

  const result = await resolveAgentModel(models, employee("read"), {
    connectionId: "c",
    model: "x",
    reasoningEffort: "high",
  });

  expect(result.model).toBe("own");
  expect(mocks.logged).toHaveBeenCalledOnce();
});

it("passes on an error that is not about the agent", async () => {
  const models = modelsOf(() => Promise.reject(new Error("boom")));

  await expect(
    resolveAgentModel(models, employee("read"), {
      connectionId: "c",
      model: "x",
    }),
  ).rejects.toThrow("boom");
});

it("asks for an access mode of the earlier workspace level", async () => {
  const models = modelsOf(() => Promise.resolve(assignment({})));

  await expect(
    employeeAssignment(models, employee("workspace"), undefined),
  ).rejects.toMatchObject({ code: "accessModeRequired" });
});

it("adds the run options of the access level", async () => {
  const models = modelsOf(() => Promise.resolve(assignment({ model: "own" })));

  const result = await employeeAssignment(models, employee("yolo"), undefined);

  expect(result.model).toBe("own");
  expect(result.run).toBeDefined();
});

it("names the job title and the role of an agent", async () => {
  const dependencies = {
    authorization: {
      snapshot: vi.fn(() =>
        Promise.resolve({
          accounts: [
            { userId: "other", role: null },
            { userId: "a", role: { name: "Boss" } },
            { userId: "b", role: null },
          ],
        }),
      ),
    },
    store: {
      identities: () => ({
        jobTitles: () => Promise.resolve(new Map([["a", "Lead"]])),
      }),
    },
  } as unknown as Parameters<typeof agentIdentity>[0];

  expect(await agentIdentity(dependencies, "a")).toEqual({
    position: "Lead",
    roleName: "Boss",
  });
  expect(await agentIdentity(dependencies, "b")).toEqual({
    position: null,
    roleName: null,
  });
  expect(await agentIdentity(dependencies, "missing")).toEqual({
    position: null,
    roleName: null,
  });
});

it("describes the answer model with its catalog name", () => {
  expect(
    answerModelOf(
      assignment({ modelName: "Nice", isFree: true, reasoningEffort: "low" }),
    ),
  ).toEqual({
    name: "Nice",
    provider: "anthropic",
    modelId: "m",
    reasoningEffort: "low",
    isFree: true,
  });
});

it("marks OpenRouter answers as requested and falls back to the model ID", () => {
  expect(answerModelOf(assignment({ provider: "openrouter" }))).toEqual({
    name: "m",
    provider: "openrouter",
    modelId: "m",
    reasoningEffort: null,
    modelStatus: "requested",
    reasoningStatus: "requested",
    isFree: false,
  });
});
