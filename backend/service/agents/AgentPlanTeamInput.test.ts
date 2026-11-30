import { describe, expect, it } from "vitest";

import {
  readPlanOwnerParameter,
  readPlanTeamsParameter,
} from "./AgentPlanTeamInput";

describe("readPlanTeamsParameter", () => {
  it("returns undefined for an absent parameter", () => {
    expect(readPlanTeamsParameter(undefined)).toBeUndefined();
  });

  it("reads canonical entries", () => {
    expect(
      readPlanTeamsParameter([
        {
          kind: "group",
          targetId: "g1",
          canRead: true,
          canEdit: false,
          canRun: true,
        },
      ]),
    ).toEqual([
      {
        kind: "group",
        targetId: "g1",
        canRead: true,
        canEdit: false,
        canRun: true,
      },
    ]);
  });

  it("applies legacy defaults, denying edit and run only for persons", () => {
    expect(
      readPlanTeamsParameter([
        { kind: "user", id: "u1" },
        { kind: "department", id: "d1", read: false, edit: true, run: false },
      ]),
    ).toEqual([
      {
        kind: "user",
        targetId: "u1",
        canRead: true,
        canEdit: false,
        canRun: false,
      },
      {
        kind: "department",
        targetId: "d1",
        canRead: false,
        canEdit: true,
        canRun: false,
      },
    ]);
    expect(
      readPlanTeamsParameter([
        { kind: "user", id: "u1", edit: true, run: true },
      ]),
    ).toEqual([
      {
        kind: "user",
        targetId: "u1",
        canRead: true,
        canEdit: true,
        canRun: true,
      },
    ]);
    expect(readPlanTeamsParameter([{ kind: "group", id: "g1" }])).toEqual([
      {
        kind: "group",
        targetId: "g1",
        canRead: true,
        canEdit: true,
        canRun: true,
      },
    ]);
  });

  it("rejects malformed input", () => {
    expect(() => readPlanTeamsParameter("x")).toThrow();
    expect(() =>
      readPlanTeamsParameter(Array.from({ length: 51 }, () => ({}))),
    ).toThrow();
    expect(() =>
      readPlanTeamsParameter([{ kind: "robot", id: "x" }]),
    ).toThrow();
    expect(() =>
      readPlanTeamsParameter([{ kind: "group", id: "x", read: "yes" }]),
    ).toThrow();
    expect(() => readPlanTeamsParameter([null])).toThrow();
  });
});

describe("readPlanOwnerParameter", () => {
  it("passes absence and reads identifiers", () => {
    expect(readPlanOwnerParameter(undefined)).toBeUndefined();
    expect(readPlanOwnerParameter("owner")).toBe("owner");
    expect(() => readPlanOwnerParameter(" ")).toThrow();
  });
});
