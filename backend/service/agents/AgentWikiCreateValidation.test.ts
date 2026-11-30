import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { PAGES_AGENT_LIMITS } from "@/definition/PagesAgentOperations";

import { readAgentWikiCreate } from "./AgentWikiCreateValidation";

function code(input: Readonly<Record<string, unknown>>): string | undefined {
  try {
    readAgentWikiCreate(input);
  } catch (error: unknown) {
    return error instanceof AgentOperationError ? error.code : "other";
  }
  return undefined;
}

const valid = {
  operationId: "op",
  projectId: "pr",
  parentId: null,
  title: "T",
  content: "C",
  icon: null,
  assetIds: ["a", "b"],
};

describe("readAgentWikiCreate", () => {
  it("reads a full request without scope", () => {
    expect(readAgentWikiCreate(valid)).toEqual(valid);
  });

  it("reads scope and null project", () => {
    expect(
      readAgentWikiCreate({
        ...valid,
        projectId: null,
        parentId: "par",
        scope: "private",
        icon: "x",
      }),
    ).toMatchObject({ projectId: null, parentId: "par", scope: "private" });
    expect(readAgentWikiCreate({ ...valid, scope: "project" }).scope).toBe(
      "project",
    );
    expect(readAgentWikiCreate({ ...valid, scope: "instance" }).scope).toBe(
      "instance",
    );
  });

  it("rejects malformed input", () => {
    expect(code({ ...valid, extra: 1 })).toBe("INVALID_REQUEST");
    expect(code({ ...valid, title: 1 })).toBe("INVALID_REQUEST");
    expect(code({ ...valid, content: 1 })).toBe("INVALID_REQUEST");
    expect(code({ ...valid, icon: 1 })).toBe("INVALID_REQUEST");
    expect(code({ ...valid, assetIds: "x" })).toBe("INVALID_REQUEST");
    expect(code({ ...valid, assetIds: Array(101).fill("a") })).toBe(
      "INVALID_REQUEST",
    );
    expect(code({ ...valid, assetIds: ["a", "a"] })).toBe("INVALID_REQUEST");
    expect(code({ ...valid, assetIds: [" "] })).toBe("INVALID_REQUEST");
    expect(code({ ...valid, assetIds: ["a".repeat(201)] })).toBe(
      "INVALID_REQUEST",
    );
    expect(code({ ...valid, assetIds: [1] })).toBe("INVALID_REQUEST");
    expect(code({ ...valid, scope: "bad" })).toBe("INVALID_REQUEST");
  });

  it("rejects oversized content", () => {
    expect(
      code({
        ...valid,
        content: "a".repeat(PAGES_AGENT_LIMITS.wikiContentBytes + 1),
      }),
    ).toBe("PAYLOAD_TOO_LARGE");
  });
});
