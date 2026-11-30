import { describe, expect, it } from "vitest";

import { wikiImportFingerprint } from "./WikiImportFingerprint";

import type { AgentImportPlanInput } from "@/definition/AgentImportManifest";
import type { WikiImportTargetState } from "./WikiImportFingerprint";

const INPUT: AgentImportPlanInput = {
  projectId: "p1",
  parentId: null,
  manifest: {
    version: "1",
    index: [
      { sourceKey: "b.md", title: "B", titleSource: "filename" },
      { sourceKey: "a.md", title: "A", titleSource: "h1" },
    ],
    files: [
      { sourceKey: "b.md", content: "# B" },
      { sourceKey: "a.md", content: "# A", title: "A" },
    ],
  },
};

const STATE: WikiImportTargetState = {
  canWrite: true,
  parents: [
    { id: "x", revision: 1, parentId: "y" },
    { id: "y", revision: 2, parentId: null },
  ],
  children: [
    { id: "c2", title: "Two" },
    { id: "c1", title: "One" },
  ],
};

describe("wikiImportFingerprint", () => {
  it("returns a sha256 hex digest independent of collection order", () => {
    const reordered: AgentImportPlanInput = {
      ...INPUT,
      manifest: {
        ...INPUT.manifest,
        index: [...INPUT.manifest.index].reverse(),
        files: [...INPUT.manifest.files].reverse(),
      },
    };
    const state = {
      ...STATE,
      parents: [...STATE.parents].reverse(),
      children: [...STATE.children].reverse(),
    };

    const first = wikiImportFingerprint(INPUT, STATE);

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(wikiImportFingerprint(reordered, state)).toBe(first);
  });

  it("changes with the visible state", () => {
    expect(
      wikiImportFingerprint(INPUT, { ...STATE, canWrite: false }),
    ).not.toBe(wikiImportFingerprint(INPUT, STATE));
  });
});
