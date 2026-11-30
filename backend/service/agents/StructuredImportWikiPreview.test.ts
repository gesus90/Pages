import { beforeEach, describe, expect, it, vi } from "vitest";

import { WikiPageNotFoundError } from "@/backend/error/WikiErrors";
import { WIKI_SCOPE } from "@/definition/Wiki";

import { previewWiki } from "./StructuredImportWikiPreview";
import { structuredWikiApplyInput } from "./StructuredImportWiki";
import {
  wikiImportPackage,
  wikiImportSourceFingerprint,
} from "./WikiImportPackage";

import type { StoredAgentImportSource } from "@/backend/database/repositories/agents/AgentImportRepository";
import type {
  AgentImportEdge,
  AgentImportIssue,
  AgentImportPage,
  AgentImportPlan,
} from "@/definition/AgentImportManifest";
import type { StructuredImportEnvironment } from "./StructuredImportEnvironment";
import type { PreviewContribution } from "./StructuredImportStepPreview";
import type { StructuredWikiPackage } from "./StructuredImportWiki";

const requirePage = vi.hoisted(() => vi.fn());

vi.mock("@/backend/service/wiki/WikiPageReader", () => ({
  WikiPageReader: class {
    public readonly require = requirePage;
  },
}));

function pageOf(key: string, sourceKeys: string[] = [key]): AgentImportPage {
  return {
    key,
    title: key,
    titleSource: "h1",
    sourceKeys,
    isDirectory: false,
    contentBytes: 1,
    level: 0,
    action: "create",
  };
}

function issueOf(
  reason: AgentImportIssue["reason"],
  extra: Partial<AgentImportIssue> = {},
): AgentImportIssue {
  return {
    code: "INVALID_REQUEST",
    reason,
    sourceKeys: [],
    ...extra,
  };
}

interface Scenario {
  readonly pages: AgentImportPage[];
  readonly edges?: AgentImportEdge[];
  readonly errors?: AgentImportIssue[];
  readonly conflicts?: AgentImportIssue[];
  readonly mappings?: Record<string, Partial<StoredAgentImportSource>>;
}

function planOf(scenario: Scenario): AgentImportPlan {
  return {
    projectId: "pid",
    parentId: null,
    fingerprint: "fp",
    pages: scenario.pages,
    edges: scenario.edges ?? [],
    errors: scenario.errors ?? [],
    conflicts: scenario.conflicts ?? [],
    assets: [],
  } as unknown as AgentImportPlan;
}

function packageOf(plan: AgentImportPlan): StructuredWikiPackage {
  const files = plan.pages
    .flatMap((page) => page.sourceKeys)
    .map((sourceKey) => ({ sourceKey, content: `content ${sourceKey}` }));
  return {
    projectKey: "p",
    projectId: "pid",
    request: {
      projectId: "pid",
      parentId: null,
      manifest: { version: "1", index: [], files },
    },
    bindings: [],
    links: [],
    usage: new Map(),
    errors: [],
  };
}

function hashOf(plan: AgentImportPlan, key: string): string {
  const pack = packageOf(plan);
  const input = structuredWikiApplyInput(pack, plan.fingerprint);
  const source = wikiImportPackage(input, plan).find(
    (candidate) => candidate.targetKey === key,
  );
  if (!source) return "";
  const edge = plan.edges.find((candidate) => candidate.childKey === key);
  return wikiImportSourceFingerprint(
    input,
    source,
    edge?.parent ?? { kind: "existing", pageId: null },
  );
}

async function run(scenario: Scenario): Promise<PreviewContribution> {
  const plan = planOf(scenario);
  const mappings = scenario.mappings ?? {};
  const findSource = async (
    ...call: string[]
  ): Promise<StoredAgentImportSource | null> => {
    const sourceKey = call[1] ?? "";
    const partial = mappings[sourceKey];
    if (!partial) return null;
    const mapping: unknown = {
      targetKind: "wiki",
      targetId: "target",
      targetRevision: 1,
      contentHash: hashOf(plan, sourceKey),
      ...partial,
    };
    return mapping as StoredAgentImportSource;
  };
  const environment: unknown = {
    wiki: {},
    viewer: { scope: "scope" },
    imports: { findSource: vi.fn(findSource) },
  };
  return previewWiki(environment as StructuredImportEnvironment, {
    package: packageOf(plan),
    plan,
  });
}

function livePage(overrides: Record<string, unknown> = {}): object {
  return {
    projectId: "pid",
    scope: WIKI_SCOPE.PROJECT,
    revision: 1,
    parentId: null,
    isTemplate: false,
    ...overrides,
  };
}

beforeEach(() => {
  requirePage.mockReset();
  requirePage.mockResolvedValue(livePage());
});

describe("previewWiki diagnoses", () => {
  it("marks pages with errors invalid and keeps converted issues", async () => {
    const result = await run({
      pages: [pageOf("a.md"), pageOf("b.md"), pageOf("c.md", ["x.md"])],
      errors: [
        issueOf("invalid_title", { sourceKeys: ["a.md"], limit: 5 }),
        issueOf("invalid_path", { sourceKeys: ["ignored"], targetKey: "b.md" }),
        issueOf("invalid_path", { sourceKeys: ["x.md"] }),
      ],
    });
    expect(result.objects.map((o) => o.action)).toEqual([
      "invalid",
      "invalid",
      "invalid",
    ]);
    expect(result.errors[0]).toMatchObject({ keys: ["a.md"], limit: 5 });
    expect(result.errors[1]).toEqual({
      code: "INVALID_REQUEST",
      reason: "invalid_path",
      keys: ["b.md"],
    });
  });

  it("separates title clashes from other conflicts", async () => {
    const result = await run({
      pages: [pageOf("a.md"), pageOf("b.md"), pageOf("c.md")],
      conflicts: [
        issueOf("group_content_conflict", { sourceKeys: ["a.md"] }),
        issueOf("title_conflict", { sourceKeys: ["b.md"] }),
      ],
    });
    expect(result.objects.map((o) => [o.action, o.reason])).toEqual([
      ["conflict", "source_changed"],
      ["conflict", "title_conflict"],
      ["create", null],
    ]);
  });

  it("treats a conflicting plan page as a title clash", async () => {
    const page = { ...pageOf("a.md"), action: "conflict" as const };
    const result = await run({ pages: [page] });
    expect(result.objects[0]?.reason).toBe("title_conflict");
  });
});

describe("previewWiki planning of new pages", () => {
  it("builds edges and blocks pages below parents that will not exist", async () => {
    const dir = { ...pageOf("dir", []), isDirectory: true };
    const result = await run({
      pages: [
        dir,
        pageOf("a.md"),
        pageOf("bad.md"),
        pageOf("b.md"),
        pageOf("c.md"),
        pageOf("d.md"),
      ],
      edges: [
        { childKey: "a.md", parent: { kind: "planned", key: "dir" } },
        { childKey: "b.md", parent: { kind: "planned", key: "bad.md" } },
        { childKey: "c.md", parent: { kind: "existing", pageId: "x" } },
      ],
      errors: [issueOf("invalid_path", { sourceKeys: ["bad.md"] })],
    });
    expect(result.objects.map((o) => o.action)).toEqual([
      "create",
      "create",
      "invalid",
      "blocked",
      "create",
      "create",
    ]);
    expect(result.edges.map((e) => e.to)).toEqual([
      "existing:root",
      "dir",
      "existing:root",
      "bad.md",
      "existing:x",
      "existing:root",
    ]);
    expect(result.objects[3]?.reason).toBe("blocked");
    expect(result.objects[0]).toMatchObject({
      kind: "wiki",
      project: "p",
      targetId: null,
    });
  });
});

describe("previewWiki mapped pages", () => {
  it("reports unchanged pages and ignores a title clash with an own page", async () => {
    const result = await run({
      pages: [pageOf("a.md")],
      conflicts: [issueOf("title_conflict", { targetKey: "a.md" })],
      mappings: { "a.md": {} },
    });
    expect(result.objects[0]).toMatchObject({
      action: "unchanged",
      targetId: "target",
    });
    expect(result.conflicts).toEqual([]);
  });

  it("detects changed sources and targets", async () => {
    const dir = { ...pageOf("dir", []), isDirectory: true };
    const edges: AgentImportEdge[] = [
      { childKey: "a.md", parent: { kind: "planned", key: "dir" } },
      { childKey: "b.md", parent: { kind: "planned", key: "dir" } },
      { childKey: "c.md", parent: { kind: "planned", key: "dir" } },
      { childKey: "d.md", parent: { kind: "planned", key: "dir" } },
    ];
    const pages: Record<string, object> = {
      rev: livePage({ revision: 2 }),
      tpl: livePage({ isTemplate: true }),
      par: livePage({ parentId: "other" }),
    };
    requirePage.mockImplementation(
      async (...call: string[]) => pages[call[1] ?? ""] ?? livePage(),
    );
    const result = await run({
      pages: [
        dir,
        pageOf("a.md"),
        pageOf("b.md"),
        pageOf("c.md"),
        pageOf("d.md"),
      ],
      edges,
      mappings: {
        dir: { targetId: "dirId" },
        "a.md": { contentHash: "stale" },
        "b.md": { targetId: "rev" },
        "c.md": { targetId: "tpl" },
        "d.md": { targetId: "par" },
      },
    });
    expect(result.objects.map((o) => [o.action, o.reason])).toEqual([
      ["unchanged", null],
      ["conflict", "source_changed"],
      ["conflict", "target_changed"],
      ["conflict", "target_changed"],
      ["conflict", "target_changed"],
    ]);
    expect(result.conflicts.map((c) => c.keys)).toEqual([
      ["a.md"],
      ["b.md"],
      ["c.md"],
      ["d.md"],
    ]);
  });
});

describe("previewWiki mapped parents and removals", () => {
  it("matches a planned parent whose target is not known", async () => {
    requirePage.mockResolvedValue(livePage({ parentId: "x" }));
    const dir = { ...pageOf("dir", []), isDirectory: true };
    const result = await run({
      pages: [dir, pageOf("a.md")],
      edges: [{ childKey: "a.md", parent: { kind: "planned", key: "dir" } }],
      mappings: { "a.md": {} },
    });
    expect(result.objects[1]?.reason).toBe("target_changed");
  });

  it("compares an existing parent and a page without a source", async () => {
    requirePage.mockResolvedValue(livePage({ parentId: "x" }));
    const unselected = { ...pageOf("dir", []), isDirectory: true };
    const result = await run({
      pages: [pageOf("a.md"), unselected],
      edges: [{ childKey: "a.md", parent: { kind: "existing", pageId: "x" } }],
      mappings: { "a.md": {}, dir: { contentHash: "" } },
    });
    expect(result.objects[0]?.action).toBe("unchanged");
    expect(result.objects[1]).toMatchObject({
      action: "conflict",
      reason: "target_changed",
    });
    expect(result.objects[1]?.targetId).toBe("target");
  });

  it("reports a removed target", async () => {
    requirePage.mockImplementation(async (...call: string[]) => {
      const id = call[1];
      if (id === "gone") throw new WikiPageNotFoundError();
      if (id === "foreign") return livePage({ projectId: "other" });
      return livePage({ scope: WIKI_SCOPE.INSTANCE });
    });
    const result = await run({
      pages: [pageOf("a.md"), pageOf("b.md"), pageOf("c.md"), pageOf("d.md")],
      mappings: {
        "a.md": { targetKind: "ticket" },
        "b.md": { targetId: "gone" },
        "c.md": { targetId: "foreign" },
        "d.md": { targetId: "global" },
      },
    });
    expect(result.objects.map((o) => [o.reason, o.targetId])).toEqual([
      ["target_removed", null],
      ["target_removed", null],
      ["target_removed", null],
      ["target_removed", null],
    ]);
  });

  it("passes on other failures of the page reader", async () => {
    requirePage.mockRejectedValue(new Error("boom"));
    await expect(
      run({ pages: [pageOf("a.md")], mappings: { "a.md": {} } }),
    ).rejects.toThrow("boom");
  });
});
