import { describe, expect, it, vi } from "vitest";

import { WikiPageNotFoundError } from "@/backend/error/WikiErrors";
import { WIKI_SCOPE } from "@/definition/Wiki";

import { WikiImportPlanner } from "./WikiImportPlanner";

import type { WikiRepository } from "@/backend/database/repositories/WikiRepository";
import type { WikiAccess } from "@/backend/service/wiki/WikiAccess";
import type {
  AgentImportFile,
  AgentImportIndexEntry,
  AgentImportIssue,
  AgentImportPlan,
} from "@/definition/AgentImportManifest";
import type { User } from "@/definition/User";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const ACTOR = { id: "u1" } as unknown as User;

interface Setup {
  readonly pages?: Record<string, Record<string, unknown>>;
  readonly children?: { id: string; title: string }[];
  readonly canWrite?: boolean;
  readonly projectIds?: string[];
  readonly failure?: Error;
}

function page(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    projectId: "p1",
    scope: WIKI_SCOPE.PROJECT,
    isTemplate: false,
    revision: 1,
    parentId: null,
    ...overrides,
  };
}

function entry(
  sourceKey: string,
  title: string,
  titleSource: AgentImportIndexEntry["titleSource"] = "h1",
): AgentImportIndexEntry {
  return { sourceKey, title, titleSource };
}

function file(sourceKey: string, content: string): AgentImportFile {
  return { sourceKey, content };
}

async function plan(
  index: AgentImportIndexEntry[],
  files: AgentImportFile[],
  setup: Setup = {},
  parentId: string | null = null,
): Promise<AgentImportPlan> {
  const repository = {
    pages: {
      findVisible: (scope: unknown, id: string) => {
        if (setup.failure) return Promise.reject(setup.failure);
        return Promise.resolve(setup.pages?.[id] ?? null);
      },
      listProjectChildren: () => Promise.resolve(setup.children ?? []),
    },
  } as unknown as WikiRepository;
  const access = {
    resolve: () =>
      Promise.resolve({
        canWrite: setup.canWrite ?? true,
        scope: { projectIds: setup.projectIds ?? ["p1"] },
      }),
  } as unknown as WikiAccess;
  const response = await new WikiImportPlanner(repository, access).plan(ACTOR, {
    projectId: "p1",
    parentId,
    manifest: { version: "1", index, files },
  });
  return response.result as AgentImportPlan;
}

function reasons(issues: readonly AgentImportIssue[]): string[] {
  return issues.map((issue) => issue.reason);
}

describe("WikiImportPlanner.plan", () => {
  it("plans a valid package with directories, groups and assets", async () => {
    const result = await plan(
      [
        entry("root.md", "Root"),
        entry("docs/index.md", "Docs"),
        entry("docs/guide.md", "Guide"),
        entry("loose.md", "loose", "filename"),
        entry("missing.md", "missing", "filename"),
      ],
      [
        file("root.md", "# Root\n![x](img.png)"),
        file("docs/index.md", "# Docs"),
        file("docs/guide.md", "# Guide\n[f](file.pdf)"),
        file("loose.md", "text"),
      ],
    );

    expect(result.valid).toBe(true);
    expect(result.contentComplete).toBe(false);
    expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(result.pages.map((entryPage) => entryPage.key)).toEqual([
      "directory:docs",
      "file:loose.md",
      "file:missing.md",
      "file:root.md",
      "file:docs/guide.md",
    ]);
    expect(
      result.pages.every((entryPage) => entryPage.action === "create"),
    ).toBe(true);
    expect(result.pages[2]?.contentBytes).toBeNull();
    expect(result.assets).toEqual([
      { sourceKey: "root.md", url: "img.png", kind: "image" },
      { sourceKey: "docs/guide.md", url: "file.pdf", kind: "file" },
    ]);
  });

  it("groups a root readme as a directory page without a title", async () => {
    const result = await plan(
      [entry("README.md", "Root"), entry("a.md", "A")],
      [file("README.md", "# Root")],
    );

    expect(result.pages[0]).toMatchObject({ key: "directory:.", level: 1 });
    expect(result.valid).toBe(true);
    expect(result.pages[0]?.title).toBe("Root");
    expect(result.edges[1]?.parent).toEqual({
      kind: "planned",
      key: "directory:.",
    });
  });

  it("completes the content flag when every source is loaded", async () => {
    const result = await plan([entry("a.md", "A")], [file("a.md", "# A")]);

    expect(result.contentComplete).toBe(true);
  });

  it("places the package below an existing parent chain", async () => {
    const result = await plan(
      [entry("a.md", "A")],
      [file("a.md", "# A")],
      {
        pages: {
          p: page("p", { parentId: "root", revision: 4 }),
          root: page("root"),
        },
      },
      "p",
    );

    expect(result.valid).toBe(true);
    expect(result.edges[0]?.parent).toEqual({ kind: "existing", pageId: "p" });
    expect(result.pages[0]?.level).toBe(3);
  });

  it.each([
    ["missing", {}],
    ["foreign project", { pages: { p: page("p", { projectId: "other" }) } }],
    ["private", { pages: { p: page("p", { scope: WIKI_SCOPE.PRIVATE }) } }],
  ])("rejects a %s parent as not found", async (name, setup) => {
    await expect(
      plan([entry("a.md", "A")], [], setup as Setup, "p"),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rethrows unexpected failures while reading the parents", async () => {
    await expect(
      plan([entry("a.md", "A")], [], { failure: new Error("db") }, "p"),
    ).rejects.toThrow("db");
    await expect(
      plan(
        [entry("a.md", "A")],
        [],
        { failure: new WikiPageNotFoundError() },
        "p",
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("WikiImportPlanner.plan target", () => {
  it("rejects a project outside the viewer scope", async () => {
    await expect(
      plan([entry("a.md", "A")], [], { projectIds: [] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("marks everything invalid without write permission or below a template", async () => {
    const readOnly = await plan([entry("a.md", "A")], [file("a.md", "# A")], {
      canWrite: false,
    });
    const template = await plan(
      [entry("a.md", "A")],
      [file("a.md", "# A")],
      { pages: { p: page("p", { isTemplate: true }) } },
      "p",
    );

    expect(reasons(readOnly.errors)).toEqual(["write_permission_required"]);
    expect(readOnly.pages[0]?.action).toBe("invalid");
    expect(readOnly.valid).toBe(false);
    expect(reasons(template.errors)).toEqual(["invalid_parent"]);
  });

  it("diagnoses invalid paths, depth, missing and mismatching index entries", async () => {
    const deep = `${Array(10).fill("d").join("/")}/x.md`;
    const result = await plan(
      [
        entry("bad\\path.md", "Bad"),
        entry("notmd.txt", "Txt"),
        entry("a/ b.md", "B"),
        entry("a/../c.md", "C"),
        entry("/lead.md", "Lead"),
        entry("ń.md", "N"),
        entry(deep, "Deep"),
        entry("h.md", "Wrong"),
        entry("e.md", "Different", "explicit"),
        entry("f.md", "Fallback", "filename"),
      ],
      [
        file("h.md", "# Right"),
        file("e.md", "plain"),
        file("unlisted.md", "# U"),
        file("f.md", "plain"),
      ],
    );

    expect(reasons(result.errors)).toEqual(
      expect.arrayContaining([
        "invalid_path",
        "tree_too_deep",
        "missing_index_entry",
        "index_mismatch",
      ]),
    );
    expect(
      result.errors.filter((issue) => issue.reason === "index_mismatch"),
    ).toHaveLength(3);
    expect(result.valid).toBe(false);
  });
});

describe("WikiImportPlanner.plan diagnostics", () => {
  it("reports duplicate sources and group conflicts", async () => {
    const result = await plan(
      [
        entry("a.md", "A"),
        entry("a.md", "A"),
        entry("docs/README.md", "Docs"),
        entry("docs/index.md", "Docs"),
      ],
      [file("a.md", "# A"), file("a.md", "# A")],
    );

    expect(reasons(result.conflicts)).toEqual(
      expect.arrayContaining([
        "duplicate_source",
        "duplicate_content",
        "group_content_conflict",
      ]),
    );
    expect(
      result.pages.some((entryPage) => entryPage.action === "conflict"),
    ).toBe(true);
  });

  it("reports invalid titles and overlong trees", async () => {
    const parents: Record<string, Record<string, unknown>> = {};
    for (let position = 0; position < 10; position += 1)
      parents[`n${String(position)}`] = page(`n${String(position)}`, {
        parentId: position === 9 ? null : `n${String(position + 1)}`,
      });
    const result = await plan(
      [
        entry("empty.md", "", "explicit"),
        entry("long.md", "T".repeat(201), "explicit"),
      ],
      [],
      { pages: parents },
      "n0",
    );

    expect(reasons(result.errors)).toEqual(
      expect.arrayContaining(["invalid_title", "tree_too_deep"]),
    );
  });

  it("reports title conflicts among siblings and with existing children", async () => {
    const result = await plan(
      [
        entry("a/x.md", "Same"),
        entry("b/x.md", "Same"),
        entry("one.md", "One"),
        entry("two.md", "One"),
        entry("exists.md", "Existing"),
      ],
      [],
      { children: [{ id: "c1", title: "  Existing " }] },
    );

    const conflicts = result.conflicts.filter(
      (issue) => issue.reason === "title_conflict",
    );
    expect(conflicts.map((issue) => issue.targetKey)).toEqual(
      expect.arrayContaining(["file:one.md", "file:two.md", "file:exists.md"]),
    );
    expect(
      conflicts.find((issue) => issue.targetKey === "file:exists.md")
        ?.existingPageIds,
    ).toEqual(["c1"]);
  });
});

describe("WikiImportPlanner.plan conflicts", () => {
  it("blocks children of a directory that cannot be created", async () => {
    const result = await plan(
      [entry("docs/a.md", "A")],
      [file("docs/a.md", "# A")],
      { children: [{ id: "c1", title: "docs" }] },
    );

    expect(result.pages.map((entryPage) => entryPage.action)).toEqual([
      "conflict",
      "blocked",
    ]);
  });

  it("rejects a plan whose response exceeds the limit", async () => {
    const images = Array.from(
      { length: 1100 },
      (unused, position) => `![](${String(position)}.png)`,
    ).join("\n");
    const keys = ["a", "b"].map((name) => `${name.repeat(480)}.md`);

    await expect(
      plan(
        keys.map((key) => entry(key, "T", "explicit")),
        keys.map((key) => ({ sourceKey: key, content: images, title: "T" })),
      ),
    ).rejects.toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
      details: { constraint: "responseBytes" },
    });
  });
});
