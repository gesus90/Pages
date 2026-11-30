import { describe, expect, it, vi } from "vitest";

import { bindAgentParameters } from "./AgentParameterBinding";

import type { AgentReferenceResolvers } from "./AgentParameterBinding";
import type {
  AgentParameter,
  AgentParameterValue,
} from "@/definition/AgentParameters";
import type { AgentPlanAssetFile } from "@/definition/AgentPlanAsset";
import type { ResolvedAgentTicket } from "@/definition/AgentTicketParameter";

const ticket: ResolvedAgentTicket = {
  id: "ticket-1",
  key: "KEY-1",
  title: "Title",
  description: "Described",
  assets: [],
  markdown: "# Ticket",
  version: "v1",
};

const assetFile: AgentPlanAssetFile = {
  assetId: "asset-1",
  fileName: "plan.png",
  mediaType: "image/png",
  kind: "image",
  size: 12,
  digest: "abc",
};

function parameter(
  name: string,
  type: AgentParameter["type"],
  overrides: Partial<AgentParameter> = {},
): AgentParameter {
  return {
    name,
    type,
    description: "",
    isRequired: false,
    defaultValue: null,
    ...overrides,
  };
}

function resolvers(
  overrides: Partial<AgentReferenceResolvers> = {},
): AgentReferenceResolvers {
  return {
    ticket: vi.fn(async () => ticket),
    workspace: vi.fn(async () => ({ path: "/work" })),
    wiki: vi.fn(async () => ({
      markdown: "Wiki ![x](https://example.com/a.png)",
      link: "/wiki/page-1",
      version: "w1",
    })),
    asset: vi.fn(async () => assetFile),
    ...overrides,
  };
}

function bind(
  markdown: string,
  parameters: readonly AgentParameter[],
  input: unknown,
  options: {
    readonly references?: AgentReferenceResolvers;
    readonly directoryParameter?: string | null;
  } = {},
): ReturnType<typeof bindAgentParameters> {
  return bindAgentParameters(
    {
      markdown,
      parameters,
      directoryParameter: options.directoryParameter ?? null,
    },
    input,
    options.references ?? resolvers(),
  );
}

const text = (value: string): AgentParameterValue => ({
  type: "text",
  text: value,
});

describe("bindAgentParameters validation", () => {
  it("refuses run notes", async () => {
    await expect(bind("{{@run.notes}}", [], {})).rejects.toMatchObject({
      code: "run_notes_unsupported",
    });
  });

  it("refuses a template with issues unless the binding may be incomplete", async () => {
    await expect(bind("{{unknown}}", [], {})).rejects.toMatchObject({
      code: "parameter_invalid",
    });
    const result = await bind(
      "{{unknown}}",
      [],
      {},
      { references: resolvers({ allowIncomplete: true }) },
    );
    expect(result.markdown).toBe("");
  });

  it.each([null, [], "text", 3])("refuses the bindings %j", async (input) => {
    await expect(bind("", [], input)).rejects.toMatchObject({
      code: "parameter_invalid",
    });
  });

  it("refuses an undeclared binding, but tolerates it when incomplete", async () => {
    await expect(bind("", [], { other: text("x") })).rejects.toMatchObject({
      code: "parameter_invalid",
    });
    await expect(
      bind(
        "",
        [],
        { other: text("x") },
        { references: resolvers({ allowIncomplete: true }) },
      ),
    ).resolves.toMatchObject({ markdown: "" });
  });

  it("refuses a value of another type than the declaration", async () => {
    await expect(
      bind("{{n}}", [parameter("n", "number")], { n: text("x") }),
    ).rejects.toMatchObject({ code: "parameter_invalid" });
  });

  it("requires required parameters and the directory parameter", async () => {
    await expect(
      bind("{{t}}", [parameter("t", "text", { isRequired: true })], {}),
    ).rejects.toMatchObject({ code: "parameter_required" });
    await expect(
      bind("", [parameter("w", "workspace")], {}, { directoryParameter: "w" }),
    ).rejects.toMatchObject({ code: "parameter_required" });
  });

  it("requires a value for every named placeholder", async () => {
    await expect(
      bind("{{t}}", [parameter("t", "text")], { t: null }),
    ).rejects.toMatchObject({ code: "parameter_required" });
  });

  it("refuses a result that grows too large", async () => {
    const huge = text("x".repeat(1_000_001));
    await expect(
      bind("{{t}}", [parameter("t", "text", { defaultValue: huge })], {}),
    ).rejects.toMatchObject({ code: "parameter_invalid" });
  });
});

describe("bindAgentParameters incomplete bindings", () => {
  const incomplete = resolvers({ allowIncomplete: true });

  it("keeps usable values, drops invalid, mistyped and empty ones", async () => {
    const result = await bind(
      "{{a}}|{{b}}|{{c}}|{{d}}|{{e}}|{{f}}",
      [
        parameter("a", "text"),
        parameter("b", "text"),
        parameter("c", "text"),
        parameter("d", "number"),
        parameter("e", "text"),
        parameter("f", "text", { defaultValue: text("fallback") }),
      ],
      {
        a: text("kept"),
        b: { type: "bogus" },
        c: text("  "),
        d: text("wrong type"),
        e: null,
      },
      { references: incomplete },
    );
    expect(result.markdown).toBe("kept|||||fallback");
    expect(result.values).toMatchObject({ a: text("kept"), b: null, d: null });
  });

  it("passes on an error that is not a validation error", async () => {
    const broken = {
      type: "text",
      get text(): string {
        throw new TypeError("broken");
      },
    };
    await expect(
      bind(
        "",
        [parameter("a", "text")],
        { a: broken },
        { references: incomplete },
      ),
    ).rejects.toThrow("broken");
  });

  it("renders placeholders without a replacement as empty text", async () => {
    const result = await bind(
      "[{{t.path}}]",
      [parameter("t", "text")],
      {},
      { references: incomplete },
    );
    expect(result.markdown).toBe("[]");
  });
});

describe("bindAgentParameters resolution", () => {
  it("substitutes text, numbers and unbound values", async () => {
    const filled = await bind(
      "{{a}} {{b}} {{c}}",
      [
        parameter("a", "text"),
        parameter("b", "number"),
        parameter("c", "text", { defaultValue: text("default") }),
        parameter("e", "text"),
      ],
      { a: text("one"), b: { type: "number", number: 0 } },
    );
    expect(filled.markdown).toBe("one 0 default");
    expect(filled.directory).toBeNull();
    expect(filled.wikiVersions).toEqual({});
  });

  it("resolves a ticket and hands its files over when the text or assets are named", async () => {
    const result = await bind(
      "{{t}} {{t.description}}",
      [parameter("t", "ticket")],
      { t: { type: "ticket", ticketId: "ticket-1" } },
    );
    expect(result.markdown).toBe("# Ticket Described");
    expect(result.tickets).toEqual({ t: ticket });
    expect(result.assetInputs).toEqual([{ parameter: "t", ticket }]);
    const assets = await bind("{{t.assets}}", [parameter("t", "ticket")], {
      t: { type: "ticket", ticketId: "ticket-1" },
    });
    expect(assets.markdown).toContain('"ticketKey":"KEY-1"');
    expect(assets.assetInputs).toHaveLength(1);
    const described = await bind(
      "{{t.description}}",
      [parameter("t", "ticket")],
      { t: { type: "ticket", ticketId: "ticket-1" } },
    );
    expect(described.assetInputs).toEqual([]);
  });

  it("refuses a ticket without a ticket resolver", async () => {
    await expect(
      bind(
        "{{t}}",
        [parameter("t", "ticket")],
        { t: { type: "ticket", ticketId: "ticket-1" } },
        { references: resolvers({ ticket: undefined }) },
      ),
    ).rejects.toMatchObject({ code: "parameter_ticket_unavailable" });
  });

  it("resolves an asset and always hands the file over", async () => {
    const result = await bind("{{a}}", [parameter("a", "asset")], {
      a: { type: "asset", assetId: "asset-1" },
    });
    expect(result.markdown).toContain("plan.png (image, image/png, 12 bytes");
    expect(result.assetInputs).toMatchObject([
      { parameter: "a", owner: "asset" },
    ]);
    await expect(
      bind(
        "{{a}}",
        [parameter("a", "asset")],
        { a: { type: "asset", assetId: "asset-1" } },
        { references: resolvers({ asset: undefined }) },
      ),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });

  it("resolves the workspace of the directory parameter", async () => {
    const references = resolvers();
    const result = await bind(
      "{{w.path}}",
      [parameter("w", "workspace"), parameter("o", "workspace")],
      {
        w: { type: "workspace", workspaceId: "ws-1" },
        o: { type: "workspace", workspaceId: "ws-2" },
      },
      { references, directoryParameter: "w" },
    );
    expect(result.markdown).toBe("/work");
    expect(result.directory).toBe("/work");
  });

  it("resolves a wiki page and hands its text over only when the markdown is named", async () => {
    const wiki = { type: "wiki", pageId: "page-1" };
    const named = await bind(
      "{{w.link}} {{w.markdown}}",
      [parameter("w", "wiki")],
      { w: wiki },
    );
    expect(named.markdown).toContain("/wiki/page-1 Wiki");
    expect(named.markdown).toContain("not-fetched");
    expect(named.wikiVersions).toEqual({ w: "w1" });
    expect(named.assetInputs).toMatchObject([
      { parameter: "w", owner: "wiki" },
    ]);
    const linked = await bind("{{w.link}}", [parameter("w", "wiki")], {
      w: wiki,
    });
    expect(linked.assetInputs).toEqual([]);
  });
});
