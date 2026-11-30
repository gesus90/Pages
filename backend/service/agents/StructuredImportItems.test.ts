import { describe, expect, it } from "vitest";

import {
  failedStructuredItem,
  StructuredStepBlockedError,
  storedTargetId,
  toStructuredItem,
} from "./StructuredImportItems";

import type { StoredAgentImportItem } from "@/backend/database/repositories/agents/AgentImportRepository";
import type { AgentStructuredImportItem } from "@/definition/AgentStructuredImportManifest";
import type { StructuredStep } from "./StructuredImportPlanner";

const STRUCTURED_ITEM: AgentStructuredImportItem = {
  kind: "ticket",
  sourceKey: "ticket:a",
  targetKey: "ticket:a",
  action: "created",
  targetId: "t1",
  key: "PRJ-1",
  link: null,
  parentId: null,
  milestoneId: null,
  assets: [],
  reason: null,
  errorCode: null,
};

const WIKI_ITEM = {
  sourceKey: "a.md",
  targetKey: "a",
  action: "created",
  pageId: "p1",
  link: "/wiki/p1",
  assets: [],
  errorCode: null,
} as unknown as StoredAgentImportItem;

const STEP: StructuredStep = {
  kind: "milestone",
  key: "milestone:m",
  name: "m",
  project: "p",
  label: "M",
};

describe("StructuredStepBlockedError", () => {
  it("carries a fixed message", () => {
    expect(new StructuredStepBlockedError().message).toBe(
      "A source this one builds on is unavailable.",
    );
  });
});

describe("toStructuredItem", () => {
  it("returns a structured item unchanged", () => {
    expect(toStructuredItem(STRUCTURED_ITEM)).toBe(STRUCTURED_ITEM);
  });

  it("turns a wiki outcome into a wiki item", () => {
    expect(toStructuredItem(WIKI_ITEM)).toMatchObject({
      kind: "wiki",
      sourceKey: "a.md",
      targetId: "p1",
      key: null,
      reason: null,
    });
  });
});

describe("storedTargetId", () => {
  it("is null without an outcome or after a failure", () => {
    expect(storedTargetId(null)).toBeNull();
    expect(storedTargetId({ ...STRUCTURED_ITEM, action: "failed" })).toBeNull();
  });

  it("reads the target of either kind of outcome", () => {
    expect(storedTargetId(STRUCTURED_ITEM)).toBe("t1");
    expect(storedTargetId(WIKI_ITEM)).toBe("p1");
  });
});

describe("failedStructuredItem", () => {
  it("reports a conflict for CONFLICT", () => {
    expect(
      failedStructuredItem(STEP, "CONFLICT", "target_changed"),
    ).toMatchObject({
      kind: "milestone",
      action: "conflict",
      reason: "target_changed",
      errorCode: "CONFLICT",
    });
  });

  it("reports a failure for any other code", () => {
    expect(failedStructuredItem(STEP, "NOT_FOUND", null)).toMatchObject({
      action: "failed",
      reason: null,
      errorCode: "NOT_FOUND",
    });
  });
});
