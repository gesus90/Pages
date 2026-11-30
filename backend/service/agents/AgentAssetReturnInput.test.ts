import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { readAssetReturn, readAssetUploadInput } from "./AgentAssetReturnInput";

const ticketId = "11111111-1111-1111-1111-111111111111";
const pageId = "22222222-2222-2222-2222-222222222222";
const source = "33333333-3333-3333-3333-333333333333";
const digest = "a".repeat(64);

function rejects(input: unknown): void {
  expect(() => readAssetUploadInput(input)).toThrow(AgentOperationError);
}

describe("readAssetUploadInput", () => {
  it("accepts a plain upload for a ticket", () => {
    expect(readAssetUploadInput({ fileName: "a.txt", ticketId })).toEqual({
      fileName: "a.txt",
      ticketId,
      pageId: undefined,
      request: undefined,
    });
  });

  it("rejects malformed bodies", () => {
    rejects(null);
    rejects("text");
    rejects([]);
    rejects({ fileName: "a", other: 1 });
    rejects({ fileName: 1 });
    rejects({ fileName: "a", ticketId: 5 });
    rejects({ fileName: "a", ticketId: "not-an-id" });
    rejects({ fileName: "a", ticketId, pageId });
  });

  it("requires revision metadata for a page", () => {
    rejects({ fileName: "a", pageId });
    expect(
      readAssetUploadInput({ fileName: "a", pageId, operationId: "op-1" })
        .request,
    ).toEqual({
      operationId: "op-1",
      sourceAttachmentId: undefined,
      sourceType: undefined,
      expectedDigest: undefined,
      replace: false,
    });
  });
});

describe("readAssetReturn", () => {
  it("returns nothing without any revision field", () => {
    expect(readAssetReturn({ ticketId })).toBeUndefined();
  });

  it("requires a destination and a valid operation id", () => {
    expect(() => readAssetReturn({ operationId: "op" })).toThrow();
    expect(() => readAssetReturn({ ticketId, replace: false })).toThrow();
    expect(() =>
      readAssetReturn({ ticketId, operationId: "bad id" }),
    ).toThrow();
    expect(readAssetReturn({ pageId, operationId: "op" })?.operationId).toBe(
      "op",
    );
  });

  it("accepts a full revision", () => {
    expect(
      readAssetReturn({
        ticketId,
        operationId: "op",
        sourceAttachmentId: source,
        sourceType: "wiki",
        expectedDigest: digest,
        replace: true,
      }),
    ).toEqual({
      operationId: "op",
      sourceAttachmentId: source,
      sourceType: "wiki",
      expectedDigest: digest,
      replace: true,
    });
  });

  it("rejects incomplete or invalid sources", () => {
    const base = { ticketId, operationId: "op" };
    expect(() =>
      readAssetReturn({ ...base, sourceAttachmentId: source }),
    ).toThrow();
    expect(() =>
      readAssetReturn({ ...base, expectedDigest: digest }),
    ).toThrow();
    expect(() => readAssetReturn({ ...base, replace: true })).toThrow();
    expect(() =>
      readAssetReturn({
        ...base,
        sourceAttachmentId: "short",
        expectedDigest: digest,
      }),
    ).toThrow();
    expect(() =>
      readAssetReturn({
        ...base,
        sourceAttachmentId: source,
        expectedDigest: "short",
      }),
    ).toThrow();
  });

  it("validates the replace flag and the origin type", () => {
    const base = { ticketId, operationId: "op" };
    expect(() => readAssetReturn({ ...base, replace: "yes" })).toThrow();
    expect(() => readAssetReturn({ ...base, sourceType: "ticket" })).toThrow();
    expect(() =>
      readAssetReturn({
        ...base,
        sourceAttachmentId: source,
        expectedDigest: digest,
        sourceType: "other",
      }),
    ).toThrow();
    expect(
      readAssetReturn({
        ...base,
        sourceAttachmentId: source,
        expectedDigest: digest,
        sourceType: "agent",
      })?.sourceType,
    ).toBe("agent");
  });
});
