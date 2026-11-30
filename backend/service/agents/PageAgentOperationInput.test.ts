import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  readPageAgentFields,
  readPageAgentListRequest,
  readPageAgentReadRequest,
  readPageAgentRevision,
  readPageAgentSharing,
  readPageAgentWriteRequest,
  requirePageAgentModelsRequest,
} from "./PageAgentOperationInput";

function refuses(action: () => unknown): void {
  try {
    action();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(AgentOperationError);
    return;
  }
  throw new Error("accepted");
}

describe("readPageAgentRevision", () => {
  it("accepts positive safe integers only", () => {
    expect(readPageAgentRevision(3)).toBe(3);
    refuses(() => readPageAgentRevision("3"));
    refuses(() => readPageAgentRevision(1.5));
    refuses(() => readPageAgentRevision(0));
  });
});

describe("readPageAgentSharing", () => {
  it("reads private, global and restricted shares", () => {
    expect(readPageAgentSharing({ scope: "private" })).toEqual({
      scope: "private",
      groupIds: [],
      departmentIds: [],
    });
    expect(readPageAgentSharing({ scope: "global" }).scope).toBe("global");
    expect(
      readPageAgentSharing({
        scope: "restricted",
        operator: "and",
        groupIds: ["b", "a", "b"],
        departmentIds: ["d"],
      }),
    ).toEqual({
      scope: "restricted",
      operator: "and",
      groupIds: ["a", "b"],
      departmentIds: ["d"],
    });
  });

  it.each([
    ["not an object", "x"],
    ["unknown key", { scope: "private", x: 1 }],
    ["unknown scope", { scope: "other" }],
    ["bad group list", { scope: "restricted", groupIds: "g" }],
    [
      "too many ids",
      {
        scope: "restricted",
        groupIds: Array.from({ length: 101 }, (_, i) => `g${i}`),
      },
    ],
    ["bad department list", { scope: "restricted", departmentIds: 1 }],
    ["bad operator", { scope: "restricted", groupIds: ["g"], operator: "xor" }],
    ["restricted without targets", { scope: "restricted" }],
    ["private with targets", { scope: "private", groupIds: ["g"] }],
    ["private with operator", { scope: "private", operator: "or" }],
  ])("refuses %s", (label, input) => {
    refuses(() => readPageAgentSharing(input));
  });
});

describe("readPageAgentFields", () => {
  it("reads nothing for no fields", () => {
    expect(readPageAgentFields({})).toEqual({});
  });

  it("reads every field", () => {
    const fields = readPageAgentFields({
      name: "  N ",
      instruction: "text",
      parameters: [],
      directoryParameter: null,
      modelProfileId: "m",
      reasoningEffort: null,
      sharing: { scope: "global" },
    });
    expect(fields).toMatchObject({
      name: "N",
      instruction: "text",
      parameters: [],
      directoryParameter: null,
      modelProfileId: "m",
      reasoningEffort: null,
    });
    expect(
      readPageAgentFields({ directoryParameter: "p", reasoningEffort: "high" }),
    ).toEqual({ directoryParameter: "p", reasoningEffort: "high" });
    expect(
      readPageAgentFields({
        parameterChanges: [{ action: "remove", name: "a" }],
      }).parameterChanges,
    ).toHaveLength(1);
  });

  it.each([
    ["non-text name", { name: 1 }],
    ["blank name", { name: " " }],
    ["long name", { name: "x".repeat(201) }],
    ["non-text instruction", { instruction: 1 }],
    ["long instruction", { instruction: "x".repeat(200_001) }],
    ["non-text effort", { reasoningEffort: 1 }],
    ["blank effort", { reasoningEffort: " " }],
    ["long effort", { reasoningEffort: "x".repeat(25) }],
    [
      "both parameter forms",
      { parameters: [], parameterChanges: [{ action: "remove", name: "a" }] },
    ],
  ])("refuses %s", (label, input) => {
    refuses(() => readPageAgentFields(input));
  });
});

describe("request readers", () => {
  it("reads list, read and models requests", () => {
    expect(readPageAgentListRequest({ cursor: "c", limit: 2 })).toEqual({
      cursor: "c",
      limit: 2,
    });
    expect(readPageAgentReadRequest({ agentId: "a" })).toBe("a");
    expect(() => requirePageAgentModelsRequest({})).not.toThrow();
    refuses(() => readPageAgentListRequest({ x: 1 }));
    refuses(() => readPageAgentReadRequest({}));
    refuses(() => requirePageAgentModelsRequest({ x: 1 }));
  });
});

describe("readPageAgentWriteRequest", () => {
  it("reads a create call", () => {
    expect(
      readPageAgentWriteRequest("agents.create", {
        operationId: "op",
        name: " Name ",
        instruction: "i",
      }),
    ).toEqual({
      operation: "agents.create",
      operationId: "op",
      fields: { instruction: "i", name: "Name" },
    });
    refuses(() =>
      readPageAgentWriteRequest("agents.create", {
        operationId: "op",
        name: "n",
        parameterChanges: [],
      }),
    );
  });

  it("reads an update call", () => {
    expect(
      readPageAgentWriteRequest("agents.update", {
        operationId: "op",
        agentId: "a",
        expectedRevision: 2,
        name: "n",
      }),
    ).toEqual({
      operation: "agents.update",
      operationId: "op",
      agentId: "a",
      expectedRevision: 2,
      fields: { name: "n" },
    });
    refuses(() =>
      readPageAgentWriteRequest("agents.update", {
        operationId: "op",
        agentId: "a",
        expectedRevision: 2,
      }),
    );
  });
});
