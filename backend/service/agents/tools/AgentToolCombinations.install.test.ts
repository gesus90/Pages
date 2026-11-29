import { beforeEach, describe, expect, it, vi } from "vitest";

import { agentToolDefinition } from "./AgentToolRegistry";
import {
  READY,
  activated,
  fixture,
  location,
  release,
  releaseView,
  state,
} from "./AgentToolCombinationsTestFixture";

import type { Fixture } from "./AgentToolCombinationsTestFixture";

const activation = vi.hoisted(() => ({
  update: vi.fn(),
  rollback: vi.fn(),
  inputs: [] as unknown[],
}));

vi.mock("./AgentToolActivation", () => ({
  AgentToolActivation: vi.fn(function activationDouble(input: unknown) {
    activation.inputs.push(input);
    return { update: activation.update, rollback: activation.rollback };
  }),
}));

describe("AgentToolCombinations update target checks", () => {
  beforeEach(() => {
    activation.update.mockReset();
  });

  async function updateWith(
    f: Fixture,
    configure: () => void,
  ): Promise<unknown> {
    configure();
    return f.combinations
      .change("node", "update")
      .catch((error: unknown) => error);
  }

  it("requires a finished update search", async () => {
    const f = fixture();
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(false);
    const error = await updateWith(f, () => undefined);
    expect(error).toMatchObject({ diagnostic: "update_not_checked" });
  });

  it("rejects an incompatible release", async () => {
    const f = fixture();
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(releaseView("incompatible"));
    const error = await updateWith(f, () => undefined);
    expect(error).toMatchObject({ diagnostic: "release_incompatible" });
  });

  it("rejects a missing release", async () => {
    const f = fixture();
    f.states.set("node", state(location("n"), READY));
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(releaseView("current"));
    vi.spyOn(f.updates, "target").mockReturnValue(null);
    const error = await updateWith(f, () => undefined);
    expect(error).toMatchObject({ diagnostic: "release_unavailable" });
  });

  it("updates a managed tool whose health is not ready", async () => {
    const f = fixture();
    f.states.set(
      "node",
      state(location("n", { version: "9.0.0" }), {
        ...READY,
        status: "failed",
      }),
    );
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(
      releaseView("update_available"),
    );
    vi.spyOn(f.updates, "target").mockReturnValue(release("9.0.0"));
    activation.update.mockResolvedValue([]);
    await f.combinations.change("node", "update");
    expect(activation.update).toHaveBeenCalledOnce();
  });

  it("updates an external tool to the managed target", async () => {
    const f = fixture();
    f.states.set("node", state(location("n", { source: "system" })));
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(
      releaseView("update_available"),
    );
    vi.spyOn(f.updates, "target").mockReturnValue(release("1.0.0"));
    activation.update.mockResolvedValue([]);
    await f.combinations.change("node", "update");
    expect(activation.update).toHaveBeenCalledOnce();
  });
});

describe("AgentToolCombinations.exactTarget and install", () => {
  const node = agentToolDefinition("node");
  const bubblewrap = agentToolDefinition("bubblewrap");
  const codex = agentToolDefinition("codex");

  beforeEach(() => {
    activation.update.mockReset();
  });

  it("returns null without a release source or version", async () => {
    const f = fixture();
    await expect(
      f.combinations.exactTarget(bubblewrap, "1.0.0"),
    ).resolves.toBeNull();
    await expect(f.combinations.exactTarget(node, null)).resolves.toBeNull();
  });

  it("returns the confirmed release", async () => {
    const f = fixture();
    vi.spyOn(f.updates, "exact").mockResolvedValue(release("24.1.0"));
    await expect(f.combinations.exactTarget(node, "24.1.0")).resolves.toEqual(
      release("24.1.0"),
    );
  });

  it("refuses an archive without digest", async () => {
    const f = fixture();
    vi.spyOn(f.updates, "exact").mockResolvedValue(null);
    await expect(
      f.combinations.exactTarget(node, "24.1.0"),
    ).rejects.toMatchObject({ diagnostic: "release_unavailable" });
  });

  it("falls back to the npm integrity check for a package", async () => {
    const f = fixture();
    vi.spyOn(f.updates, "exact").mockResolvedValue(null);
    await expect(f.combinations.exactTarget(codex, "1.2.3")).resolves.toEqual(
      release("1.2.3"),
    );
  });

  it("rejects an installation without a version", async () => {
    const f = fixture();
    await expect(f.combinations.install(node, null)).rejects.toMatchObject({
      diagnostic: "not_installed",
    });
  });

  it("installs a tool without release source at its version", async () => {
    const f = fixture();
    const loc = location("bwrap");
    activation.update.mockResolvedValue([activated("bubblewrap", loc)]);
    await f.combinations.install(bubblewrap, "0.9.0");
    expect(activation.update).toHaveBeenCalledWith(
      { tool: bubblewrap, target: release("0.9.0") },
      null,
    );
    expect(f.states.get("bubblewrap")?.location).toBe(loc);
    expect(f.lock).toHaveBeenCalledWith("bubblewrap");
  });

  it("installs the exact release of a CLI under its own lock", async () => {
    const f = fixture();
    vi.spyOn(f.updates, "exact").mockResolvedValue(release("1.2.3"));
    activation.update.mockResolvedValue([]);
    await f.combinations.install(codex, "1.2.3");
    expect(f.lock).toHaveBeenCalledWith("codex");
  });
});

describe("AgentToolCombinations install target of an explicit installation", () => {
  it("takes the reviewed release when no search found a target", async () => {
    const f = fixture();
    vi.spyOn(f.updates, "target").mockReturnValue(null);
    vi.spyOn(f.updates, "exact").mockResolvedValue(release("1.0.0"));
    activation.update.mockResolvedValue([]);
    await f.combinations.change("codex", "install");
    expect(activation.update).toHaveBeenCalledOnce();
  });
});
