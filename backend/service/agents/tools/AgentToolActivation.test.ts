import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentToolActivation } from "./AgentToolActivation";
import { AgentToolReadinessError } from "./AgentToolReadinessError";
import { agentToolDefinition } from "./AgentToolRegistry";

import type { CliHome } from "@/backend/agents/cli/CliContracts";
import type { AgentToolPhase } from "@/definition/AgentTools";
import type { AgentToolDefinition } from "./AgentToolRegistry";
import type {
  AgentToolHealth,
  AgentToolHealthChecks,
  AgentToolInstallation,
  AgentToolLocation,
  AgentToolRelease,
  AgentToolStorage,
} from "./AgentToolContracts";

type AgentToolActivationCombination = NonNullable<
  AgentToolStorage["activateCombination"]
>;

const HOME: CliHome = { root: "/r", home: "/h", config: "/c", work: "/w" };
const CODEX = agentToolDefinition("codex");
const ADAPTER = agentToolDefinition("codex_acp");
const NODE = agentToolDefinition("node");

function location(file: string, version: string | null): AgentToolLocation {
  return { file, source: "managed", release: `${file}.d`, version };
}

function release(version: string): AgentToolRelease {
  return { version, integrity: null, archiveUrl: null, dependencies: {} };
}

function ready(version: string): AgentToolHealth {
  return { status: "ready", diagnostic: "ready", version };
}

interface Setup {
  readonly activation: AgentToolActivation;
  readonly files: {
    readonly candidate: Mock<AgentToolStorage["candidate"]>;
    readonly discard: Mock<AgentToolStorage["discard"]>;
    readonly previous: Mock<AgentToolStorage["previous"]>;
    readonly current: Mock<AgentToolStorage["current"]>;
    readonly activate: Mock<AgentToolStorage["activate"]>;
  };
  readonly install: Mock<AgentToolInstallation["install"]>;
  readonly check: Mock<AgentToolHealthChecks["check"]>;
  readonly locate: Mock<
    (tool: AgentToolDefinition) => Promise<AgentToolLocation | null>
  >;
  readonly phases: AgentToolPhase[];
}

function setup(
  options: { combination?: Mock<AgentToolActivationCombination> } = {},
): Setup {
  const phases: AgentToolPhase[] = [];
  const files = {
    candidate: vi
      .fn<AgentToolStorage["candidate"]>()
      .mockImplementation((tool, version) =>
        Promise.resolve(location(`/new/${tool.id}`, version)),
      ),
    discard: vi.fn<AgentToolStorage["discard"]>().mockResolvedValue(undefined),
    previous: vi.fn<AgentToolStorage["previous"]>().mockResolvedValue(null),
    current: vi.fn<AgentToolStorage["current"]>().mockResolvedValue(null),
    activate: vi
      .fn<AgentToolStorage["activate"]>()
      .mockResolvedValue(undefined),
  };
  const install = vi
    .fn<AgentToolInstallation["install"]>()
    .mockResolvedValue(undefined);
  const check = vi
    .fn<AgentToolHealthChecks["check"]>()
    .mockImplementation((tool, found) =>
      Promise.resolve(ready(found.version ?? "1.0.0")),
    );
  const locate = vi
    .fn<(tool: AgentToolDefinition) => Promise<AgentToolLocation | null>>()
    .mockResolvedValue(location("/old", "1.0.0"));
  const storage: AgentToolStorage = {
    root: "/root",
    home: () => Promise.resolve(HOME),
    remove: () => Promise.resolve(),
    readEnabled: () => Promise.resolve([]),
    writeEnabled: () => Promise.resolve(),
    ...files,
    ...(options.combination
      ? { activateCombination: options.combination }
      : {}),
  };
  const activation = new AgentToolActivation({
    files: storage,
    installer: { install },
    health: { check },
    signal: new AbortController().signal,
    progress: (phase) => phases.push(phase),
    locate,
  });
  return { activation, files, install, check, locate, phases };
}

function combinationMock(): Mock<AgentToolActivationCombination> {
  return vi.fn<AgentToolActivationCombination>().mockResolvedValue(undefined);
}

describe("AgentToolActivation update", () => {
  it("publishes a candidate CLI in one step", async () => {
    const combination = combinationMock();
    const s = setup({ combination });
    const result = await s.activation.update(
      { tool: CODEX, target: release("2.0.0") },
      null,
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.location.version).toBe("2.0.0");
    expect(combination).toHaveBeenCalledOnce();
    expect(s.phases).toEqual(["installing_cli", "verifying_cli", "activating"]);
  });

  it("uses runtime phases and the adapter phases", async () => {
    const s = setup();
    await s.activation.update(
      { tool: NODE, target: release("2.0.0") },
      { tool: ADAPTER, target: release("3.0.0") },
    );
    expect(s.phases).toContain("installing_runtime");
    expect(s.phases).toContain("verifying_runtime");
    expect(s.phases).toContain("installing_adapter");
    expect(s.phases).toContain("verifying_adapter");
    expect(s.check.mock.calls[1]?.[3]).toMatchObject({ file: "/new/node" });
  });

  it("publishes one by one without a combination step", async () => {
    const s = setup();
    const result = await s.activation.update(
      { tool: CODEX, target: release("2.0.0") },
      { tool: ADAPTER, target: release("3.0.0") },
    );
    expect(result).toHaveLength(2);
    expect(s.files.activate).toHaveBeenCalledTimes(2);
  });
});

describe("AgentToolActivation update with kept tools", () => {
  it("keeps a kept CLI and checks the adapter with it", async () => {
    const s = setup({ combination: combinationMock() });
    const result = await s.activation.update(
      { tool: CODEX, target: null },
      { tool: ADAPTER, target: release("3.0.0") },
    );
    expect(result.map((entry) => entry.tool.id)).toEqual(["codex_acp"]);
    expect(s.check.mock.calls[1]?.[3]).toMatchObject({ file: "/old" });
  });

  it("publishes nothing when nothing changed", async () => {
    const combination = combinationMock();
    const s = setup({ combination });
    const result = await s.activation.update(
      { tool: CODEX, target: null },
      { tool: ADAPTER, target: null },
    );
    expect(result).toEqual([]);
    expect(combination).not.toHaveBeenCalled();
  });

  it("refuses a kept tool that is not installed", async () => {
    const s = setup();
    s.locate.mockResolvedValue(null);
    await expect(
      s.activation.update({ tool: CODEX, target: null }, null),
    ).rejects.toMatchObject({ diagnostic: "not_installed" });
  });

  it("refuses a kept adapter that is incompatible", async () => {
    const s = setup();
    s.check.mockResolvedValueOnce(ready("1.0.0")).mockResolvedValueOnce({
      status: "failed",
      diagnostic: "execution_failed",
      version: null,
    });
    await expect(
      s.activation.update(
        { tool: CODEX, target: null },
        { tool: ADAPTER, target: null },
      ),
    ).rejects.toMatchObject({ diagnostic: "adapter_incompatible" });
  });
});

describe("AgentToolActivation update failures", () => {
  it("discards the candidate and rethrows when the install fails", async () => {
    const s = setup();
    s.install.mockRejectedValue(new Error("boom"));
    await expect(
      s.activation.update({ tool: CODEX, target: release("2.0.0") }, null),
    ).rejects.toThrow("boom");
    expect(s.files.discard).toHaveBeenCalledOnce();
  });

  it("refuses a candidate that reports another version", async () => {
    const s = setup();
    s.check.mockResolvedValue(ready("9.9.9"));
    await expect(
      s.activation.update({ tool: CODEX, target: release("2.0.0") }, null),
    ).rejects.toMatchObject({ diagnostic: "version_unsupported" });
    expect(s.files.discard).toHaveBeenCalledOnce();
  });

  it("uses the health diagnostic of a failed CLI check", async () => {
    const s = setup();
    s.check.mockResolvedValue({
      status: "failed",
      diagnostic: "execution_failed",
      version: null,
    });
    await expect(
      s.activation.update({ tool: CODEX, target: release("2.0.0") }, null),
    ).rejects.toMatchObject({ diagnostic: "execution_failed" });
  });

  it("discards earlier candidates when the adapter fails", async () => {
    const s = setup();
    s.install
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("adapter"));
    await expect(
      s.activation.update(
        { tool: CODEX, target: release("2.0.0") },
        { tool: ADAPTER, target: release("3.0.0") },
      ),
    ).rejects.toThrow("adapter");
    expect(s.files.discard).toHaveBeenCalledTimes(2);
  });
});

describe("AgentToolActivation publishing failures", () => {
  it("keeps a kept tool when later publishing fails", async () => {
    const s = setup();
    s.files.activate.mockRejectedValue(new Error("fail"));
    await expect(
      s.activation.update(
        { tool: CODEX, target: null },
        { tool: ADAPTER, target: release("3.0.0") },
      ),
    ).rejects.toThrow("fail");
    expect(s.files.discard).toHaveBeenCalledOnce();
  });

  it("restores what was active when a later publish step fails", async () => {
    const s = setup();
    s.files.current
      .mockResolvedValueOnce(location("/before-cli", "1.0.0"))
      .mockResolvedValueOnce(null);
    s.files.activate
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("second"))
      .mockResolvedValue(undefined);
    await expect(
      s.activation.update(
        { tool: CODEX, target: release("2.0.0") },
        { tool: ADAPTER, target: release("3.0.0") },
      ),
    ).rejects.toThrow("second");
    expect(s.files.activate).toHaveBeenLastCalledWith(
      CODEX,
      expect.objectContaining({ file: "/before-cli" }),
    );
  });

  it("does not restore a generation that had no predecessor", async () => {
    const s = setup();
    s.files.activate
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("second"));
    await expect(
      s.activation.update(
        { tool: CODEX, target: release("2.0.0") },
        { tool: ADAPTER, target: release("3.0.0") },
      ),
    ).rejects.toThrow("second");
    expect(s.files.activate).toHaveBeenCalledTimes(2);
  });
});

describe("AgentToolActivation rollback", () => {
  it("refuses without any retained generation", async () => {
    const s = setup();
    await expect(s.activation.rollback(CODEX, ADAPTER)).rejects.toBeInstanceOf(
      AgentToolReadinessError,
    );
    await expect(s.activation.rollback(CODEX, null)).rejects.toMatchObject({
      diagnostic: "rollback_failed",
    });
    expect(s.phases[0]).toBe("rolling_back");
  });

  it("refuses when the CLI has neither previous nor current generation", async () => {
    const s = setup();
    s.files.previous.mockImplementation((tool) =>
      Promise.resolve(
        tool.id === "codex_acp" ? location("/prev-adapter", "1") : null,
      ),
    );
    s.locate.mockResolvedValue(null);
    await expect(s.activation.rollback(CODEX, ADAPTER)).rejects.toMatchObject({
      tool: "codex",
      diagnostic: "rollback_failed",
    });
  });
});

describe("AgentToolActivation rollback publishing", () => {
  it("restores the previous CLI and adapter", async () => {
    const combination = combinationMock();
    const s = setup({ combination });
    s.files.previous.mockImplementation((tool) =>
      Promise.resolve(location(`/prev/${tool.id}`, "0.9.0")),
    );
    const result = await s.activation.rollback(CODEX, ADAPTER);
    expect(result.map((entry) => entry.tool.id)).toEqual([
      "codex",
      "codex_acp",
    ]);
    expect(combination).toHaveBeenCalledOnce();
  });

  it("restores only the CLI when no adapter is given", async () => {
    const s = setup();
    s.files.previous.mockResolvedValue(location("/prev", "0.9.0"));
    const result = await s.activation.rollback(CODEX, null);
    expect(result).toHaveLength(1);
  });

  it("keeps the current adapter and checks it with the restored CLI", async () => {
    const s = setup();
    s.files.previous.mockImplementation((tool) =>
      Promise.resolve(
        tool.id === "codex" ? location("/prev/codex", "0.9.0") : null,
      ),
    );
    const result = await s.activation.rollback(CODEX, ADAPTER);
    expect(result.map((entry) => entry.tool.id)).toEqual(["codex"]);
    expect(s.check.mock.calls[1]?.[3]).toMatchObject({ file: "/prev/codex" });
  });

  it("keeps the current CLI when only the adapter has a previous one", async () => {
    const s = setup();
    s.files.previous.mockImplementation((tool) =>
      Promise.resolve(
        tool.id === "codex_acp" ? location("/prev/adapter", "0.9.0") : null,
      ),
    );
    const result = await s.activation.rollback(CODEX, ADAPTER);
    expect(result.map((entry) => entry.tool.id)).toEqual(["codex_acp"]);
  });

  it("refuses when the adapter has no generation at all", async () => {
    const s = setup();
    s.files.previous.mockImplementation((tool) =>
      Promise.resolve(
        tool.id === "codex" ? location("/prev/codex", "0.9.0") : null,
      ),
    );
    s.locate.mockResolvedValue(null);
    await expect(s.activation.rollback(CODEX, ADAPTER)).rejects.toMatchObject({
      tool: "codex_acp",
      diagnostic: "rollback_failed",
    });
  });

  it("refuses when the restored CLI fails its check", async () => {
    const s = setup();
    s.files.previous.mockResolvedValue(location("/prev", "0.9.0"));
    s.check.mockResolvedValue({
      status: "failed",
      diagnostic: "execution_failed",
      version: null,
    });
    await expect(s.activation.rollback(CODEX, null)).rejects.toMatchObject({
      diagnostic: "rollback_failed",
    });
  });

  it("refuses an adapter that does not work with the restored CLI", async () => {
    const s = setup();
    s.files.previous.mockResolvedValue(location("/prev", "0.9.0"));
    s.check.mockResolvedValueOnce(ready("0.9.0")).mockResolvedValueOnce({
      status: "failed",
      diagnostic: "execution_failed",
      version: null,
    });
    await expect(s.activation.rollback(CODEX, ADAPTER)).rejects.toMatchObject({
      diagnostic: "adapter_incompatible",
    });
  });
});
