import { expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import { readPlanGroupChange } from "./AgentPlanGroupChangeInput";

it("reads a template insertion", () => {
  expect(
    readPlanGroupChange({
      action: "insertTemplate",
      templateId: "template",
      x: 10,
      y: 20,
    }),
  ).toEqual({ action: "insertTemplate", templateId: "template", x: 10, y: 20 });
});

it("reads the placement of a node in a group, a loop or the canvas", () => {
  expect(
    readPlanGroupChange({
      action: "placeNode",
      nodeId: "n",
      groupId: "g",
      x: 0,
      y: 6000,
    }),
  ).toEqual({ action: "placeNode", nodeId: "n", groupId: "g", x: 0, y: 6000 });
  expect(
    readPlanGroupChange({
      action: "placeLoopNode",
      nodeId: "n",
      loopId: "l",
      x: 1,
      y: 2,
    }),
  ).toEqual({
    action: "placeLoopNode",
    nodeId: "n",
    groupId: "l",
    x: 1,
    y: 2,
  });
  expect(
    readPlanGroupChange({
      action: "placeNode",
      nodeId: "n",
      groupId: null,
      x: 1,
      y: 2,
    }),
  ).toMatchObject({ groupId: null });
});

it("reads an ungroup with positions", () => {
  expect(
    readPlanGroupChange({
      action: "ungroup",
      nodeId: "g",
      positions: [{ nodeId: "n", x: 3, y: 4 }],
    }),
  ).toEqual({
    action: "ungroup",
    nodeId: "g",
    positions: [{ nodeId: "n", x: 3, y: 4 }],
  });
});

it("rejects coordinates outside the canvas", () => {
  for (const x of [-1, 6001, 1.5, "1"])
    expect(() =>
      readPlanGroupChange({
        action: "insertTemplate",
        templateId: "t",
        x,
        y: 0,
      }),
    ).toThrow(AgentOperationError);
});

it("rejects unknown fields and bad position lists", () => {
  expect(() =>
    readPlanGroupChange({ action: "ungroup", nodeId: "g", positions: "no" }),
  ).toThrow(AgentOperationError);
  expect(() =>
    readPlanGroupChange({
      action: "ungroup",
      nodeId: "g",
      positions: Array.from({ length: 51 }, () => ({
        nodeId: "n",
        x: 0,
        y: 0,
      })),
    }),
  ).toThrow(AgentOperationError);
  expect(() =>
    readPlanGroupChange({ action: "ungroup", nodeId: "g", extra: 1 }),
  ).toThrow(AgentOperationError);
});
