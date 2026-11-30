import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { AGENT_READ_LIMITS } from "@/definition/AgentReadChunks";

import { serializeAgentRead } from "./AgentReadSerialization";

describe("serializeAgentRead", () => {
  it("serializes a small result", () => {
    expect(serializeAgentRead({ a: "b" })).toBe('{"a":"b"}');
  });

  it("rejects an unserializable result", () => {
    expect(() => serializeAgentRead(undefined)).toThrow(
      expect.objectContaining({ code: "INVALID_REQUEST" }),
    );
  });

  it("stops while walking large string collections", () => {
    const text = "x".repeat(AGENT_READ_LIMITS.totalBytes);
    expect(() => serializeAgentRead({ text })).toThrow(AgentOperationError);
  });

  it("rejects a serialization that escapes beyond the byte limit", () => {
    const text = "\u0001".repeat(AGENT_READ_LIMITS.totalBytes / 4);
    expect(() => serializeAgentRead(text)).toThrow(
      expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }),
    );
  });
});
