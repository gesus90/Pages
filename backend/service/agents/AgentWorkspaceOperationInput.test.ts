import { describe, expect, it } from "vitest";

import {
  readWorkspaceListRequest,
  readWorkspaceReadRequest,
  readWorkspaceWriteRequest,
} from "./AgentWorkspaceOperationInput";

describe("readWorkspaceListRequest", () => {
  it("defaults the project to null", () => {
    expect(readWorkspaceListRequest({ cursor: "c", limit: 3 })).toEqual({
      projectId: null,
      cursor: "c",
      limit: 3,
    });
  });

  it("reads a project", () => {
    expect(readWorkspaceListRequest({ projectId: "p" }).projectId).toBe("p");
  });

  it("refuses unknown parameters and non-objects", () => {
    expect(() => readWorkspaceListRequest({ other: 1 })).toThrow();
    expect(() => readWorkspaceListRequest(null)).toThrow();
  });
});

describe("readWorkspaceReadRequest", () => {
  it("reads the identifier", () => {
    expect(readWorkspaceReadRequest({ workspaceId: "w" })).toBe("w");
  });

  it("refuses a missing identifier", () => {
    expect(() => readWorkspaceReadRequest({})).toThrow();
  });
});

describe("readWorkspaceWriteRequest", () => {
  it("reads a create call", () => {
    const input = { operationId: "o", name: 1, path: 2, projectId: 3 };
    expect(readWorkspaceWriteRequest("workspaces.create", input)).toEqual({
      operation: "workspaces.create",
      operationId: "o",
      name: 1,
      path: 2,
      projectId: 3,
    });
  });

  it("reads a remove call", () => {
    const input = { operationId: "o", workspaceId: "w", expectedRevision: 2 };
    expect(readWorkspaceWriteRequest("workspaces.remove", input)).toEqual({
      operation: "workspaces.remove",
      ...input,
    });
  });

  it("reads an update call with only the given changes", () => {
    const input = {
      operationId: "o",
      workspaceId: "w",
      expectedRevision: 1,
      name: "n",
    };
    expect(readWorkspaceWriteRequest("workspaces.update", input)).toEqual({
      operation: "workspaces.update",
      operationId: "o",
      workspaceId: "w",
      expectedRevision: 1,
      changes: { name: "n" },
    });
  });

  it("refuses an update without changes", () => {
    expect(() =>
      readWorkspaceWriteRequest("workspaces.update", {
        operationId: "o",
        workspaceId: "w",
        expectedRevision: 1,
      }),
    ).toThrow();
  });

  it.each([0, 1.5, "1", Number.MAX_SAFE_INTEGER + 1])(
    "refuses the revision %s",
    (expectedRevision) => {
      expect(() =>
        readWorkspaceWriteRequest("workspaces.remove", {
          operationId: "o",
          workspaceId: "w",
          expectedRevision,
        }),
      ).toThrow();
    },
  );
});
