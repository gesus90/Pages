import { describe, expect, it } from "vitest";

import { SwarmAllowances } from "./SwarmAllowances";

import type { SwarmWorkspaceState } from "./SwarmWorkspaceState";

function state(
  entries: Record<string, string>,
  head = "h",
  index = "i",
): SwarmWorkspaceState {
  return { head, index, entries: new Map(Object.entries(entries)) };
}

const AT = "2026-01-01T00:00:00.000Z";
const H1 = { workerId: "H1", scope: ["src"], locks: [] };

describe("SwarmAllowances", () => {
  it("allows changes inside the area of an active helper", () => {
    const allowances = new SwarmAllowances();
    allowances.open("T1", [H1]);

    expect(
      allowances.close("T1", {
        before: state({}),
        after: state({ "src/a.ts": "1" }),
        at: AT,
      }),
    ).toStrictEqual([]);
  });

  it("names every active helper for a change nobody may make", () => {
    const allowances = new SwarmAllowances();
    allowances.open("T1", [H1]);
    allowances.add({ workerId: "H2", scope: ["lib"], locks: ["x.ts"] });
    allowances.add({ workerId: "H1", scope: ["more"], locks: ["y.ts"] });

    const found = allowances.close("T1", {
      before: state({}),
      after: state({ "other/a.ts": "1" }),
      at: AT,
    });

    expect(found).toStrictEqual([
      {
        kind: "outside",
        taskId: "T1",
        workerIds: ["H1", "H2"],
        files: ["other/a.ts"],
        at: AT,
      },
    ]);
  });

  it("reports a file changed once only once", () => {
    const allowances = new SwarmAllowances();
    const states = {
      before: state({}),
      after: state({ "other/a.ts": "1" }),
      at: AT,
    };
    allowances.open("T1", [H1]);
    allowances.open("T2", [H1]);

    expect(allowances.close("T1", states)).toHaveLength(1);
    expect(allowances.close("T2", states)).toStrictEqual([]);
  });

  it("reports a moved HEAD and index once per state", () => {
    const allowances = new SwarmAllowances();
    const states = {
      before: state({}),
      after: state({}, "h2", "i2"),
      at: AT,
    };
    allowances.open("T1", [H1]);
    allowances.open("T2", [H1]);

    expect(allowances.close("T1", states).map((v) => v.kind)).toStrictEqual([
      "head",
      "index",
    ]);
    expect(allowances.close("T2", states)).toStrictEqual([]);
  });

  it("closes an unknown period without allowances and drops periods", () => {
    const allowances = new SwarmAllowances();
    allowances.open("T1", [H1]);
    allowances.drop("T1");

    const found = allowances.close("T1", {
      before: state({ "a.ts": "1" }),
      after: state({}),
      at: AT,
    });

    expect(found).toStrictEqual([
      { kind: "outside", taskId: "T1", workerIds: [], files: ["a.ts"], at: AT },
    ]);
  });
});
