import { beforeEach, describe, expect, it, vi } from "vitest";

import { agentToolDefinition } from "./AgentToolRegistry";
import {
  okOutcome,
  releaseDoubles,
  searchOn,
} from "./AgentToolUpdateSearchFixture";

import type { AgentToolReleaseOutcome } from "./AgentToolReleaseCheck";
import type { ReleaseDoubles } from "./AgentToolUpdateSearchFixture";

const FAILED: AgentToolReleaseOutcome = { ok: false, failure: "failed" };
const SIGNAL = new AbortController().signal;

function outcomes(
  releases: ReleaseDoubles,
  table: Record<string, AgentToolReleaseOutcome>,
): void {
  releases.latest.mockImplementation((tool) =>
    Promise.resolve(table[tool.id] ?? okOutcome("1.0.0")),
  );
}

async function runCodex(
  releases: ReleaseDoubles,
  signal: AbortSignal = SIGNAL,
): Promise<ReturnType<typeof searchOn>> {
  const search = searchOn(releases.check);
  await search.search(signal);
  return search;
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("AgentToolUpdateSearch combinations", () => {
  it("moves a CLI and its adapter together without a range", async () => {
    const releases = releaseDoubles();
    outcomes(releases, {
      codex: okOutcome("0.171.0"),
      codex_acp: okOutcome("2.3.0"),
    });
    const search = await runCodex(releases);
    expect(search.target("codex")?.version).toBe("0.171.0");
    expect(search.target("codex_acp")).toMatchObject({
      version: "2.3.0",
      cliVersion: "0.171.0",
    });
    expect(releases.newestInRange).not.toHaveBeenCalled();
  });

  it("keeps an adapter target without a CLI version when the CLI has none", async () => {
    const releases = releaseDoubles();
    outcomes(releases, { codex: FAILED, codex_acp: okOutcome("2.3.0") });
    const search = await runCodex(releases);
    expect(search.target("codex")).toBeNull();
    expect(search.target("codex_acp")).toEqual(
      expect.objectContaining({ version: "2.3.0" }),
    );
    expect(search.target("codex_acp")).not.toHaveProperty("cliVersion");
  });

  it("keeps a failed adapter outcome as it is", async () => {
    const releases = releaseDoubles();
    outcomes(releases, { codex: okOutcome("0.171.0"), codex_acp: FAILED });
    const search = await runCodex(releases);
    expect(search.target("codex")?.version).toBe("0.171.0");
    expect(search.target("codex_acp")).toBeNull();
  });

  it("keeps the CLI when it satisfies or the range cannot be read", async () => {
    for (const range of ["^0.171.0", "latest"]) {
      const releases = releaseDoubles();
      outcomes(releases, {
        codex: okOutcome("0.171.0"),
        codex_acp: okOutcome("2.3.0", { "@openai/codex": range }),
      });
      const search = await runCodex(releases);
      expect(search.target("codex")?.version).toBe("0.171.0");
      expect(releases.newestInRange).not.toHaveBeenCalled();
    }
  });

  it("takes the reviewed pair when the range holds the CLI back", async () => {
    const releases = releaseDoubles();
    outcomes(releases, {
      codex: okOutcome("0.177.3"),
      codex_acp: okOutcome("2.14.0", { "@openai/codex": "^0.176.0" }),
    });
    releases.newestInRange.mockResolvedValue(okOutcome("0.176.1"));
    const search = await runCodex(releases);
    expect(releases.newestInRange).toHaveBeenCalledWith(
      expect.objectContaining({ id: "codex" }),
      "^0.176.0",
      expect.any(AbortSignal),
    );
    expect(search.target("codex")?.version).toBe("0.177.3");
    expect(search.target("codex_acp")).toMatchObject({
      version: "2.14.0",
      cliVersion: "0.177.3",
    });
  });

  it("falls back to the limited CLI when the reviewed pair cannot be resolved", async () => {
    const releases = releaseDoubles();
    outcomes(releases, {
      codex: okOutcome("0.178.0"),
      codex_acp: okOutcome("2.15.0", { "@openai/codex": "^0.160.0" }),
    });
    releases.newestInRange.mockResolvedValue(okOutcome("0.160.5"));
    releases.resolve.mockImplementation((tool, version) =>
      Promise.resolve(
        tool.id === "codex_acp" ? FAILED : okOutcome(version ?? "1.0.0"),
      ),
    );
    const search = await runCodex(releases);
    expect(search.target("codex")?.version).toBe("0.160.5");
    expect(search.target("codex_acp")?.version).toBe("2.15.0");
  });

  it("falls back when the reviewed CLI cannot be resolved", async () => {
    const releases = releaseDoubles();
    outcomes(releases, {
      codex: okOutcome("0.178.0"),
      codex_acp: okOutcome("2.15.0", { "@openai/codex": "^0.160.0" }),
    });
    releases.newestInRange.mockResolvedValue(okOutcome("0.160.5"));
    releases.resolve.mockResolvedValue(FAILED);
    const search = await runCodex(releases);
    expect(search.target("codex")?.version).toBe("0.160.5");
  });
});

describe("AgentToolUpdateSearch limited combinations", () => {
  it("records the failure when no CLI fits the range", async () => {
    const releases = releaseDoubles();
    outcomes(releases, {
      codex: okOutcome("0.171.0"),
      codex_acp: okOutcome("2.3.0", { "@openai/codex": "^0.160.0" }),
    });
    releases.newestInRange.mockResolvedValue({
      ok: false,
      failure: "incompatible",
    });
    releases.resolve.mockResolvedValue(FAILED);
    const search = await runCodex(releases);
    expect(search.target("codex")).toBeNull();
    expect(
      search.view(agentToolDefinition("codex"), {
        installed: true,
        version: "0.160.0",
        source: "managed",
      }).state,
    ).toBe("incompatible");
  });

  it("treats a failing range search as a failure of the CLI", async () => {
    const releases = releaseDoubles();
    outcomes(releases, {
      codex: okOutcome("0.171.0"),
      codex_acp: okOutcome("2.3.0", { "@openai/codex": "^0.160.0" }),
    });
    releases.newestInRange.mockRejectedValue(new Error("boom"));
    releases.resolve.mockResolvedValue(FAILED);
    const search = await runCodex(releases);
    expect(search.target("codex")).toBeNull();
  });

  it("does not offer the reviewed pair below the reviewed CLI", async () => {
    const releases = releaseDoubles();
    outcomes(releases, {
      codex: okOutcome("0.165.0"),
      codex_acp: okOutcome("2.3.0", { "@openai/codex": "^0.160.0" }),
    });
    releases.newestInRange.mockResolvedValue(okOutcome("0.160.5"));
    const search = await runCodex(releases);
    expect(search.target("codex")?.version).toBe("0.160.5");
    expect(releases.resolve).not.toHaveBeenCalled();
  });

  it("does not offer the reviewed pair when the limited CLI already reaches it", async () => {
    const releases = releaseDoubles();
    outcomes(releases, {
      codex: okOutcome("0.178.0"),
      codex_acp: okOutcome("2.15.0", { "@openai/codex": "~0.177.0" }),
    });
    releases.newestInRange.mockResolvedValue(okOutcome("0.177.4"));
    const search = await runCodex(releases);
    expect(search.target("codex")?.version).toBe("0.177.4");
    expect(releases.resolve).not.toHaveBeenCalled();
  });

  it("limits a CLI whose reviewed release was not checked beyond the range", async () => {
    const releases = releaseDoubles();
    outcomes(releases, {
      claude: okOutcome("2.2.0"),
      claude_acp: okOutcome("0.91.0", {
        "@anthropic-ai/claude-code": "~2.1.0",
      }),
    });
    releases.newestInRange.mockResolvedValue(okOutcome("2.1.400"));
    const search = await runCodex(releases);
    expect(search.target("claude")?.version).toBe("2.1.400");
    expect(search.target("claude_acp")).toMatchObject({
      version: "0.91.0",
      cliVersion: "2.1.400",
    });
  });
});

describe("AgentToolUpdateSearch reviewed pairs", () => {
  async function reviewed(
    cli: ReturnType<typeof agentToolDefinition>,
    adapter: ReturnType<typeof agentToolDefinition>,
  ): Promise<unknown> {
    const search = searchOn(releaseDoubles().check);
    const read = Reflect.get(search, "reviewedPair") as (
      input: unknown,
      signal: AbortSignal,
    ) => Promise<unknown>;
    return read.call(
      search,
      { cli, adapter, newest: "0.177.3", limited: FAILED },
      SIGNAL,
    );
  }

  it("offers nothing for a CLI without a reviewed version or an adapter without one", async () => {
    const codex = agentToolDefinition("codex");
    const adapter = agentToolDefinition("codex_acp");
    expect(await reviewed({ ...codex, version: null }, adapter)).toBeNull();
    expect(await reviewed(codex, { ...adapter, version: null })).toBeNull();
    expect(await reviewed({ ...codex, version: "beta" }, adapter)).toBeNull();
    expect(await reviewed(codex, adapter)).not.toBeNull();
  });
});

describe("AgentToolUpdateSearch aborting", () => {
  function abortAt(
    releases: ReleaseDoubles,
    controller: AbortController,
    toolId: string,
  ): void {
    releases.latest.mockImplementation((tool) => {
      if (tool.id === toolId) controller.abort();
      return Promise.resolve(okOutcome("1.0.0"));
    });
  }

  it("keeps no record of a tool after the abort", async () => {
    for (const toolId of ["codex", "codex_acp"]) {
      const releases = releaseDoubles();
      const controller = new AbortController();
      abortAt(releases, controller, toolId);
      const search = await runCodex(releases, controller.signal);
      expect(search.hasSearched("codex")).toBe(false);
      expect(search.hasSearched("codex_acp")).toBe(false);
      expect(search.hasSearched("claude")).toBe(false);
    }
  });

  it("keeps no record when the abort comes during the range search", async () => {
    const releases = releaseDoubles();
    const controller = new AbortController();
    outcomes(releases, {
      codex: okOutcome("0.171.0"),
      codex_acp: okOutcome("2.3.0", { "@openai/codex": "^0.160.0" }),
    });
    releases.newestInRange.mockImplementation(() => {
      controller.abort();
      return Promise.resolve(okOutcome("0.160.5"));
    });
    const search = await runCodex(releases, controller.signal);
    expect(search.hasSearched("codex")).toBe(false);
    expect(search.searchedAt()).toBeNull();
  });
});
