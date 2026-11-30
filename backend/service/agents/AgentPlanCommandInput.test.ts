import { describe, expect, it } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import {
  readPlanCommand,
  readPlanTemplateCommand,
} from "./AgentPlanCommandInput";

const BASE = { operationId: "op", planId: "plan" };

describe("readPlanCommand", () => {
  it.each(["plans.pause", "plans.resume", "plans.stop"] as const)(
    "reads %s with a run",
    (operation) => {
      expect(
        readPlanCommand(operation, {
          ...BASE,
          runId: "run",
          expectedRevision: 5,
        }),
      ).toEqual({
        operation,
        operationId: "op",
        planId: "plan",
        expectedRevision: 0,
        runId: "run",
        nodeId: null,
        name: null,
        workspaceId: null,
      });
    },
  );

  it("reads a start without a revision", () => {
    expect(readPlanCommand("plans.play", BASE)).toMatchObject({
      expectedRevision: 0,
      runId: null,
    });
    expect(() =>
      readPlanCommand("plans.play", { ...BASE, runId: "run" }),
    ).toThrowError();
  });

  it("requires a run for a run command", () => {
    expect(() => readPlanCommand("plans.stop", BASE)).toThrowError();
  });

  it("reads a delete with its revision and optional confirmation", () => {
    expect(
      readPlanCommand("plans.delete", {
        ...BASE,
        expectedRevision: 3,
        confirmation: "x",
      }),
    ).toMatchObject({ expectedRevision: 3, runId: null, name: null });
    expect(() => readPlanCommand("plans.delete", BASE)).toThrowError();
    expect(() =>
      readPlanCommand("plans.delete", { ...BASE, expectedRevision: 0 }),
    ).toThrowError();
  });

  it("reads a template save with its node and name", () => {
    expect(
      readPlanCommand("plans.templates.save", {
        ...BASE,
        expectedRevision: 2,
        nodeId: "node",
        name: " Template ",
      }),
    ).toMatchObject({ nodeId: "node", name: "Template" });
    expect(() =>
      readPlanCommand("plans.templates.save", {
        ...BASE,
        expectedRevision: 2,
        nodeId: "node",
        name: " ",
      }),
    ).toThrowError(AgentError);
  });

  it("refuses input that is not an object", () => {
    expect(() => readPlanCommand("plans.play", "x")).toThrowError();
  });
});

describe("readPlanCommand clone", () => {
  const clone = { ...BASE, expectedRevision: 4, name: " Copy " };

  it("reads a plain clone", () => {
    expect(readPlanCommand("plans.clone", clone)).toEqual({
      operation: "plans.clone",
      operationId: "op",
      planId: "plan",
      expectedRevision: 4,
      runId: null,
      nodeId: null,
      name: "Copy",
      workspaceId: null,
    });
  });

  it("reads every optional target", () => {
    const result = readPlanCommand("plans.clone", {
      ...clone,
      workspaceId: "workspace",
      oneShot: true,
      ownerId: "owner",
      teams: [
        {
          kind: "group",
          targetId: "g",
          canRead: true,
          canEdit: false,
          canRun: false,
        },
      ],
      executionTarget: { kind: "local" },
    });
    expect(result).toMatchObject({
      workspaceId: "workspace",
      oneShot: true,
      ownerId: "owner",
      teams: [{ kind: "group", targetId: "g" }],
      executionTarget: { kind: "local" },
    });
  });

  it("leaves a false one-time mark out", () => {
    expect(
      readPlanCommand("plans.clone", { ...clone, oneShot: false }),
    ).not.toHaveProperty("oneShot");
  });

  it("keeps an empty name empty for the service to default", () => {
    expect(readPlanCommand("plans.clone", { ...clone, name: "  " }).name).toBe(
      "",
    );
  });

  it.each([
    ["a non-boolean one-time mark", { oneShot: "yes" }],
    ["a missing name", { name: undefined }],
    ["an overlong name", { name: "x".repeat(121) }],
    ["a bad owner", { ownerId: 5 }],
    ["bad teams", { teams: "x" }],
    ["a bad target", { executionTarget: { kind: "other" } }],
  ])("refuses %s", (name, change) => {
    expect(() =>
      readPlanCommand("plans.clone", { ...clone, ...change }),
    ).toThrowError();
  });
});

describe("readPlanTemplateCommand", () => {
  const base = { operationId: "op", workspaceId: "w", templateId: "t" };

  it("reads a delete with an optional confirmation", () => {
    expect(
      readPlanTemplateCommand("plans.templates.delete", {
        ...base,
        confirmation: "yes",
      }),
    ).toEqual({
      operation: "plans.templates.delete",
      operationId: "op",
      workspaceId: "w",
      templateId: "t",
      name: null,
      source: null,
    });
    expect(() =>
      readPlanTemplateCommand("plans.templates.delete", {
        ...base,
        name: "x",
      }),
    ).toThrowError();
  });

  it("reads an update by name, by node or by both", () => {
    expect(
      readPlanTemplateCommand("plans.templates.update", {
        ...base,
        name: " N ",
      }),
    ).toMatchObject({ name: "N", source: null });
    expect(
      readPlanTemplateCommand("plans.templates.update", {
        ...base,
        planId: "p",
        nodeId: "n",
      }),
    ).toMatchObject({ name: null, source: { planId: "p", nodeId: "n" } });
    expect(
      readPlanTemplateCommand("plans.templates.update", {
        ...base,
        name: "N",
        planId: "p",
        nodeId: "n",
      }),
    ).toMatchObject({ name: "N", source: { planId: "p", nodeId: "n" } });
  });

  it.each([
    ["nothing to change", {}],
    ["a plan without a node", { planId: "p" }],
    ["a node without a plan", { nodeId: "n" }],
  ])("refuses an update with %s", (name, change) => {
    expect(() =>
      readPlanTemplateCommand("plans.templates.update", { ...base, ...change }),
    ).toThrowError();
  });
});
