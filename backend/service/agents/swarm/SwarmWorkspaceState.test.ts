import { describe, expect, it } from "vitest";

import {
  changedSwarmPaths,
  findSwarmViolations,
  readSwarmStatus,
} from "./SwarmWorkspaceState";

import type { SwarmWorkspaceState } from "./SwarmWorkspaceState";

function state(
  entries: Record<string, string>,
  head = "h",
  index = "i",
): SwarmWorkspaceState {
  return { head, index, entries: new Map(Object.entries(entries)) };
}

describe("readSwarmStatus", () => {
  it("reads every record kind and skips headers", () => {
    const output = [
      "# branch.oid abc",
      "1 .M N... 100644 100644 100644 a b src/my file.ts",
      "2 R. N... 100644 100644 100644 a b R100 new.ts",
      "old.ts",
      "u UU N... 1 2 3 4 a b c conflict.ts",
      "? untracked.ts",
      "! ignored.ts",
    ].join("\0");

    expect(readSwarmStatus(output)).toStrictEqual([
      {
        path: "src/my file.ts",
        signature: "1 .M N... 100644 100644 100644 a b",
      },
      {
        path: "new.ts",
        signature: "2 R. N... 100644 100644 100644 a b R100",
        origin: "old.ts",
      },
      { path: "conflict.ts", signature: "u UU N... 1 2 3 4 a b c" },
      { path: "untracked.ts", signature: "?" },
    ]);
  });

  it("gives a rename without a trailing record an empty origin", () => {
    expect(
      readSwarmStatus("2 R. N... 100644 100644 100644 a b R100 new.ts"),
    ).toStrictEqual([
      {
        path: "new.ts",
        signature: "2 R. N... 100644 100644 100644 a b R100",
        origin: "",
      },
    ]);
  });
});

describe("changedSwarmPaths", () => {
  it("names appeared, vanished and changed paths sorted", () => {
    expect(
      changedSwarmPaths(
        state({ b: "1", same: "x", gone: "y" }),
        state({ b: "2", same: "x", a: "z" }),
      ),
    ).toStrictEqual(["a", "b", "gone"]);
  });
});

describe("findSwarmViolations", () => {
  it("reports nothing for allowed changes by scope or lock", () => {
    const allowances = [
      { workerId: "H1", scope: ["src"], locks: [] },
      { workerId: "H2", scope: [], locks: ["docs/a.md"] },
    ];

    expect(
      findSwarmViolations(
        state({}),
        state({ "src/x.ts": "1", "docs/a.md": "1" }),
        allowances,
      ),
    ).toStrictEqual([]);
  });

  it("reports outside files, a moved HEAD and a changed index", () => {
    expect(
      findSwarmViolations(state({}), state({ "lib/x.ts": "1" }, "h2", "i2"), [
        { workerId: "H1", scope: ["src"], locks: [] },
      ]),
    ).toStrictEqual([
      { kind: "outside", files: ["lib/x.ts"] },
      { kind: "head", files: [] },
      { kind: "index", files: [] },
    ]);
  });
});
