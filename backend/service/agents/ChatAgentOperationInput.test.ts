import { describe, expect, it } from "vitest";

import {
  readChatAgentCloneRequest,
  readChatAgentDeleteRequest,
} from "./ChatAgentOperationInput";

const base = { operationId: "op", agentId: "a", expectedRevision: 2 };

describe("ChatAgentOperationInput", () => {
  it("reads a clone request with overrides", () => {
    expect(readChatAgentCloneRequest({ ...base, name: "Copy" })).toEqual({
      operation: "agents.clone",
      operationId: "op",
      agentId: "a",
      expectedRevision: 2,
      fields: { name: "Copy" },
    });
  });

  it("rejects a clone request with an unknown key or a bad revision", () => {
    expect(() => readChatAgentCloneRequest({ ...base, other: 1 })).toThrow();
    expect(() =>
      readChatAgentCloneRequest({ ...base, expectedRevision: 0 }),
    ).toThrow();
    expect(() => readChatAgentCloneRequest(null)).toThrow();
  });

  it("reads a delete request and ignores the confirmation", () => {
    expect(
      readChatAgentDeleteRequest({ ...base, confirmation: "yes" }),
    ).toEqual({
      operation: "agents.delete",
      operationId: "op",
      agentId: "a",
      expectedRevision: 2,
    });
  });

  it("rejects a delete request with a missing key", () => {
    expect(() => readChatAgentDeleteRequest({ operationId: "op" })).toThrow();
  });
});
