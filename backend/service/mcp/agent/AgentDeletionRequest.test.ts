import { describe, expect, it } from "vitest";

import { AgentDeletionRequest } from "./AgentDeletionRequest";

const ID = "6f1c3b9e-0c1a-4d2e-9a53-1b1c2d3e4f50";

describe("AgentDeletionRequest", () => {
  it("reads a valid delete body", () => {
    expect(
      AgentDeletionRequest.delete({ previewId: ID, operationId: ID }),
    ).toEqual({ previewId: ID, operationId: ID });
  });

  it("names a missing preview and any other invalid body", () => {
    expect(() => AgentDeletionRequest.delete({ operationId: ID })).toThrow(
      expect.objectContaining({ reason: "preview_missing" }),
    );
    expect(() => AgentDeletionRequest.delete({ previewId: "x" })).toThrow(
      expect.objectContaining({ reason: "invalid_body" }),
    );
    expect(() => AgentDeletionRequest.delete("text")).toThrow(
      expect.objectContaining({ reason: "invalid_body" }),
    );
    expect(() => AgentDeletionRequest.delete(null)).toThrow(
      expect.objectContaining({ reason: "invalid_body" }),
    );
  });

  it("reads a restore body", () => {
    expect(AgentDeletionRequest.restore({ operationId: ID })).toEqual({
      operationId: ID,
    });
    expect(() => AgentDeletionRequest.restore({})).toThrow(
      expect.objectContaining({ code: "INVALID_REQUEST" }),
    );
  });

  it("reads the list query with defaults and bounds", () => {
    expect(AgentDeletionRequest.list(new URLSearchParams())).toEqual({
      cursor: null,
      limit: 50,
    });
    expect(
      AgentDeletionRequest.list(new URLSearchParams("cursor=c&limit=7")),
    ).toEqual({ cursor: "c", limit: 7 });
    expect(() =>
      AgentDeletionRequest.list(new URLSearchParams("limit=500")),
    ).toThrow(expect.objectContaining({ reason: "invalid_query" }));
  });
});
