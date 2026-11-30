import { describe, expect, it } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";

import {
  canonicalStructuredManifest,
  isStructuredKey,
  readStructuredImportApply,
  readStructuredImportPlan,
  readStructuredManifest,
} from "./StructuredImportManifestReader";

const PROJECT = { kind: "project", key: "p", projectId: "id1" };
const TICKET = { kind: "ticket", key: "t", type: "task", title: "T" };
const MILESTONE = { kind: "milestone", key: "m", name: "M" };

function manifest(extra: Record<string, unknown> = {}): unknown {
  return { version: "1", sources: [PROJECT], ...extra };
}

function expectInvalid(input: unknown): void {
  expect(() => readStructuredManifest(input)).toThrow(AgentOperationError);
}

function limitOf(input: unknown): unknown {
  try {
    readStructuredManifest(input);
  } catch (error: unknown) {
    return (error as AgentOperationError).code;
  }
  return null;
}

describe("readStructuredManifest envelope", () => {
  it.each([
    ["a non-object", "x"],
    ["null", null],
    ["an array", []],
    ["an unknown field", { version: "1", sources: [], extra: 1 }],
    ["a wrong version", { version: "2", sources: [] }],
    ["missing sources", { version: "1" }],
  ])("rejects %s", (name, input) => {
    expectInvalid(input);
  });

  it("reads an empty manifest", () => {
    expect(readStructuredManifest({ version: "1", sources: [] })).toEqual({
      version: "1",
      sources: [],
      links: [],
      assets: [],
      wiki: null,
    });
  });

  it("rejects a list that is not an array", () => {
    expectInvalid(manifest({ links: "x" }));
  });

  it("limits sources, links and assets", () => {
    const many = (count: number): unknown[] => Array(count).fill(PROJECT);
    expect(limitOf({ version: "1", sources: many(101) })).toBe(
      "PAYLOAD_TOO_LARGE",
    );
    expect(limitOf(manifest({ links: many(201) }))).toBe("PAYLOAD_TOO_LARGE");
    expect(limitOf(manifest({ assets: many(33) }))).toBe("PAYLOAD_TOO_LARGE");
  });
});

describe("readStructuredManifest sources", () => {
  it("reads a project, milestone and ticket with defaults", () => {
    const result = readStructuredManifest({
      version: "1",
      sources: [PROJECT, MILESTONE, TICKET],
    });
    expect(result.sources).toEqual([
      PROJECT,
      {
        kind: "milestone",
        key: "m",
        project: "p",
        name: "M",
        description: "",
        startAt: null,
        dueAt: null,
      },
      {
        kind: "ticket",
        key: "t",
        project: "p",
        type: "task",
        title: "T",
        description: "",
      },
    ]);
  });

  it("keeps an explicit project and dates", () => {
    const result = readStructuredManifest({
      version: "1",
      sources: [
        PROJECT,
        { ...PROJECT, key: "q" },
        { ...MILESTONE, project: "q", startAt: "a", dueAt: "b" },
      ],
    });
    expect(result.sources[2]).toMatchObject({
      project: "q",
      startAt: "a",
      dueAt: "b",
    });
  });

  it("leaves the project empty when several projects exist", () => {
    const result = readStructuredManifest({
      version: "1",
      sources: [PROJECT, { ...PROJECT, key: "q" }, TICKET],
    });
    expect(result.sources[2]).toMatchObject({ project: "" });
  });

  it.each([
    ["an unknown kind", { kind: "x" }],
    ["a non-object source", 5],
    ["null as source", null],
    ["a project without id", { kind: "project", key: "p" }],
    ["a blank project id", { ...PROJECT, projectId: " " }],
    ["a long project id", { ...PROJECT, projectId: "x".repeat(201) }],
    ["a long key", { ...PROJECT, key: "x".repeat(101) }],
    ["a bad ticket type", { ...TICKET, type: "bug" }],
    ["a non-text title", { ...TICKET, title: 1 }],
    ["a nullable non-text date", { ...MILESTONE, startAt: 1 }],
  ])("rejects %s", (name, source) => {
    expectInvalid({ version: "1", sources: [source] });
  });

  it("accepts null dates", () => {
    const result = readStructuredManifest({
      version: "1",
      sources: [{ ...MILESTONE, startAt: null, dueAt: null }],
    });
    expect(result.sources[0]).toMatchObject({ startAt: null });
  });
});

describe("readStructuredManifest wiki sources", () => {
  const wikiSource = { kind: "wiki", key: "a.md", content: "# A" };

  it("reads a wiki source with and without a title", () => {
    const result = readStructuredManifest({
      version: "1",
      sources: [wikiSource, { ...wikiSource, key: "b.md", title: "B" }],
    });
    expect(result.sources[0]).toEqual(wikiSource);
    expect(result.sources[1]).toMatchObject({ title: "B" });
  });

  it("limits file, path and total content bytes", () => {
    const big = "x".repeat(16_385);
    expect(
      limitOf({ version: "1", sources: [{ ...wikiSource, content: big }] }),
    ).toBe("PAYLOAD_TOO_LARGE");
    expect(
      limitOf({
        version: "1",
        sources: [{ ...wikiSource, key: "k".repeat(513) }],
      }),
    ).toBe("PAYLOAD_TOO_LARGE");
    const half = "x".repeat(16_384);
    const three = [1, 2, 3].map((n) => ({
      ...wikiSource,
      key: `${n}.md`,
      content: half,
    }));
    expect(limitOf({ version: "1", sources: three })).toBe("PAYLOAD_TOO_LARGE");
  });

  it("limits the number of files", () => {
    const files = Array.from({ length: 33 }, (unused, n) => ({
      ...wikiSource,
      key: `${n}.md`,
    }));
    expect(limitOf({ version: "1", sources: files })).toBe("PAYLOAD_TOO_LARGE");
  });
});

describe("readStructuredManifest links and assets", () => {
  it("reads every kind of link", () => {
    const result = readStructuredManifest(
      manifest({
        links: [
          { type: "parent", from: "a", to: "b" },
          { type: "milestone", from: "a", to: "b" },
          { type: "dependency", from: "a", to: "b", linkType: "blocks" },
        ],
      }),
    );
    expect(result.links.map((link) => link.type)).toEqual([
      "parent",
      "milestone",
      "dependency",
    ]);
  });

  it.each([
    ["a dependency without link type", { type: "dependency" }],
    ["a parent with a link type", { type: "parent", linkType: "blocks" }],
    ["an unknown link type", { type: "other" }],
  ])("rejects %s", (name, extra) => {
    expectInvalid(manifest({ links: [{ from: "a", to: "b", ...extra }] }));
  });

  it("reads assets and rejects bad ones", () => {
    expect(
      readStructuredManifest(
        manifest({ assets: [{ path: "a.png", assetId: "x" }] }),
      ).assets,
    ).toEqual([{ path: "a.png", assetId: "x" }]);
    expectInvalid(manifest({ assets: [{ path: "a.png" }] }));
  });
});

describe("readStructuredManifest wiki target", () => {
  it("fills the single project", () => {
    const result = readStructuredManifest(
      manifest({ wiki: { parentId: null } }),
    );
    expect(result.wiki).toEqual({ project: "p", parentId: null });
  });

  it("keeps an explicit project and parent", () => {
    const result = readStructuredManifest(
      manifest({ wiki: { project: "p", parentId: "x" } }),
    );
    expect(result.wiki).toEqual({ project: "p", parentId: "x" });
  });

  it("leaves the project empty without a single project", () => {
    const result = readStructuredManifest({
      version: "1",
      sources: [],
      wiki: { parentId: null },
    });
    expect(result.wiki).toEqual({ project: "", parentId: null });
  });

  it("treats null as no target and rejects a missing parent", () => {
    expect(readStructuredManifest(manifest({ wiki: null })).wiki).toBeNull();
    expectInvalid(manifest({ wiki: {} }));
  });
});

describe("request readers", () => {
  const fingerprint = "a".repeat(64);

  it("reads a plan request", () => {
    expect(readStructuredImportPlan({ manifest: manifest() }).manifest).toEqual(
      readStructuredManifest(manifest()),
    );
  });

  it("limits the size of a plan request", () => {
    const wiki = Array.from({ length: 10 }, (unused, n) => ({
      kind: "wiki",
      key: `${n}.md`,
      content: "x".repeat(16_000),
    }));
    expect(() =>
      readStructuredImportPlan({
        manifest: { version: "1", sources: wiki, wiki: { parentId: null } },
      }),
    ).toThrow(AgentOperationError);
  });

  it("reads an apply request", () => {
    expect(
      readStructuredImportApply({
        operationId: "op",
        fingerprint,
        manifest: manifest(),
      }),
    ).toMatchObject({ operationId: "op", fingerprint });
  });

  it.each([
    ["a non-text operation ID", { operationId: 1, fingerprint }],
    ["a blank operation ID", { operationId: " ", fingerprint }],
    ["a long operation ID", { operationId: "x".repeat(201), fingerprint }],
    ["a non-text fingerprint", { operationId: "op", fingerprint: 1 }],
    ["a bad fingerprint", { operationId: "op", fingerprint: "zz" }],
  ])("rejects %s", (name, fields) => {
    expect(() =>
      readStructuredImportApply({ ...fields, manifest: manifest() }),
    ).toThrow(AgentOperationError);
  });

  it("limits the size of an apply request", () => {
    const wiki = Array.from({ length: 10 }, (unused, n) => ({
      kind: "wiki",
      key: `${n}.md`,
      content: "x".repeat(16_000),
    }));
    expect(() =>
      readStructuredImportApply({
        operationId: "op",
        fingerprint,
        manifest: { version: "1", sources: wiki, wiki: { parentId: null } },
      }),
    ).toThrow(AgentOperationError);
  });
});

describe("key helpers", () => {
  it("checks structured keys", () => {
    expect(isStructuredKey("a.b-c_1")).toBe(true);
    expect(isStructuredKey("-a")).toBe(false);
    expect(isStructuredKey("a b")).toBe(false);
  });

  it("canonicalizes independent of list order", () => {
    const first = readStructuredManifest(
      manifest({
        links: [
          { type: "parent", from: "a", to: "b" },
          { type: "parent", from: "c", to: "d" },
        ],
        assets: [
          { path: "a", assetId: "1" },
          { path: "b", assetId: "2" },
        ],
      }),
    );
    const second = {
      ...first,
      links: [...first.links].reverse(),
      assets: [...first.assets].reverse(),
    };
    expect(canonicalStructuredManifest(second)).toBe(
      canonicalStructuredManifest(first),
    );
  });
});
