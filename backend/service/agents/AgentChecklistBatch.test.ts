import { describe, expect, it, vi } from "vitest";

import {
  applyChecklistMarkers,
  planChecklistWrites,
  readChecklistBatch,
} from "./AgentChecklistBatch";

import type { MaterializedChecklist } from "@/backend/service/task/TicketChecklist";
import type { AgentChecklistItem } from "@/definition/AgentTicketChecklist";
import type { WorkItemChecklistItem } from "@/definition/Task";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const VALID = {
  operationId: "op-1",
  ticketId: "demo-4",
  expectedRevision: "rev-1",
  items: [{ itemId: "a", checked: true }],
};

function invalidWith(input: unknown): Promise<unknown> {
  return Promise.resolve().then(() => readChecklistBatch(input));
}

describe("readChecklistBatch", () => {
  it("reads a complete change", () => {
    expect(readChecklistBatch(VALID)).toEqual({
      operationId: "op-1",
      ticket: { key: "DEMO-4" },
      expectedRevision: "rev-1",
      items: [{ itemId: "a", checked: true }],
    });
  });

  it.each([
    "text",
    { ...VALID, expectedRevision: undefined },
    { ...VALID, extra: 1 },
    { ...VALID, ticketId: "no ticket!" },
  ])("rejects parameters that are not a valid change", async (input) => {
    await expect(invalidWith(input)).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
  });

  it.each([
    "x",
    [],
    Array.from({ length: 501 }, () => ({ itemId: "a", checked: true })),
    ["x"],
    [{ itemId: "a", checked: true, more: 1 }],
    [{ itemId: "a", checked: "yes" }],
    [{ itemId: "", checked: true }],
  ])("names the entry list as invalid", async (items) => {
    await expect(invalidWith({ ...VALID, items })).rejects.toMatchObject({
      code: "INVALID_REQUEST",
      details: { reason: "checklist_items_invalid" },
    });
  });

  it("rejects an entry named twice", async () => {
    const items = [
      { itemId: "a", checked: true },
      { itemId: "a", checked: false },
    ];
    await expect(invalidWith({ ...VALID, items })).rejects.toMatchObject({
      details: { reason: "checklist_item_duplicate" },
    });
  });

  it("passes an unexpected failure of an entry through", async () => {
    const failure = new Error("broken getter");
    const broken = {
      checked: true,
      get itemId(): string {
        throw failure;
      },
    };
    await expect(invalidWith({ ...VALID, items: [broken] })).rejects.toBe(
      failure,
    );
  });
});

function criterion(id: string): WorkItemChecklistItem {
  return {
    id,
    workItemId: "t1",
    title: id,
    isDone: false,
    sortOrder: 0,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
}

function checklistItem(id: string, checked: boolean): AgentChecklistItem {
  return {
    id,
    source: "criteria",
    text: id,
    checked,
    order: 0,
    depth: 0,
    parentId: null,
  };
}

const CHECKLIST: MaterializedChecklist = {
  items: [
    checklistItem("crit", false),
    checklistItem("mark", false),
    checklistItem("done", true),
    checklistItem("orphan", false),
  ],
  contentHash: "c",
  requirementsHash: "r",
  markers: new Map([["mark", 3]]),
  criteria: new Map([["crit", criterion("crit")]]),
};

describe("planChecklistWrites", () => {
  it("plans the criteria and markers that differ", () => {
    expect(
      planChecklistWrites(CHECKLIST, [
        { itemId: "crit", checked: true },
        { itemId: "mark", checked: true },
        { itemId: "done", checked: true },
      ]),
    ).toEqual({
      criteria: [{ id: "crit", isDone: true }],
      markers: [{ offset: 3, checked: true }],
    });
  });

  it("rejects an unknown entry", () => {
    expect(() =>
      planChecklistWrites(CHECKLIST, [{ itemId: "missing", checked: true }]),
    ).toThrowError(
      expect.objectContaining({
        details: { reason: "checklist_item_unknown" },
      }),
    );
  });

  it("rejects an entry that has neither a criterion nor a marker", () => {
    expect(() =>
      planChecklistWrites(CHECKLIST, [{ itemId: "orphan", checked: true }]),
    ).toThrowError(
      expect.objectContaining({
        details: { reason: "checklist_item_unknown" },
      }),
    );
  });
});

describe("applyChecklistMarkers", () => {
  it("sets exactly the named checkbox characters", () => {
    const markdown = "- [ ] one\n- [x] two";
    const checkbox = markdown.indexOf("[ ]") + 1;
    const second = markdown.indexOf("[x]") + 1;
    expect(
      applyChecklistMarkers(markdown, [
        { offset: checkbox, checked: true },
        { offset: second, checked: false },
      ]),
    ).toBe("- [x] one\n- [ ] two");
  });
});
