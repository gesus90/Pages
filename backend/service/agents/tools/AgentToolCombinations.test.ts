import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentToolReadinessError } from "./AgentToolReadinessError";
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

import type { AgentToolActivationStep } from "./AgentToolActivation";
import type { AgentToolLocation } from "./AgentToolContracts";
import type { AgentToolDefinition } from "./AgentToolRegistry";

interface ActivationInput {
  readonly locate: (
    tool: AgentToolDefinition,
  ) => Promise<AgentToolLocation | null>;
  readonly progress: (phase: "installing_cli") => void;
}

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

function resetActivation(): void {
  activation.update.mockReset();
  activation.rollback.mockReset();
  activation.inputs.length = 0;
}

describe("AgentToolCombinations.change", () => {
  it("keeps the activated location for an entry published late", async () => {
    const f = fixture();
    const late = location("late");
    const first = activated("node", location("n"));
    // Iterating yields one entry while forEach visits two, as a list that grew after publishing.
    const entries = Object.assign([first, activated("node", late)], {
      *[Symbol.iterator]() {
        yield first;
      },
    });
    activation.rollback.mockResolvedValue(entries);
    await f.combinations.change("node", "rollback");
    expect(f.states.get("node")?.location).toBe(late);
  });

  beforeEach(resetActivation);

  it("updates a combination, publishes both states and logs success", async () => {
    const f = fixture();
    const newCli = location("new-cli", { version: "2.0.0" });
    const newAdapter = location("new-adapter", { version: "2.0.0" });
    f.states.set("codex", state(location("old-cli")));
    f.states.set("codex_acp", state(location("old-adapter")));
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(
      releaseView("update_available"),
    );
    vi.spyOn(f.updates, "target").mockImplementation((id) =>
      release(id === "codex" ? "2.0.0" : "2.0.1"),
    );
    activation.update.mockResolvedValue([
      activated("codex", newCli),
      activated("codex_acp", newAdapter),
    ]);
    await f.combinations.change("codex", "update");
    const [cliStep, adapterStep] = activation.update.mock
      .calls[0] as AgentToolActivationStep[];
    expect(cliStep.target?.version).toBe("2.0.0");
    expect(adapterStep.target).toMatchObject({ cliVersion: "2.0.0" });
    expect(f.states.get("codex")?.location).toBe(newCli);
    expect(f.states.get("codex_acp")?.location).toBe(newAdapter);
    expect(f.operations.get("codex")?.state).toBe("succeeded");
    expect(f.release).toHaveBeenCalledOnce();
    const input = activation.inputs[0] as ActivationInput;
    input.progress("installing_cli");
    await expect(input.locate(agentToolDefinition("codex"))).resolves.toBe(
      f.states.get("codex")?.location,
    );
    await expect(input.locate(agentToolDefinition("node"))).resolves.toBeNull();
  });

  it("changes a lone tool without a second lock and without a lock service", async () => {
    const f = fixture(false);
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(
      releaseView("update_available"),
    );
    vi.spyOn(f.updates, "target").mockReturnValue(release("25.0.0"));
    activation.update.mockResolvedValue([
      activated("node", location("n", { version: "25.0.0" })),
    ]);
    await f.combinations.change("node", "update");
    expect(f.host.exclusive).toHaveBeenCalledOnce();
    const [cliStep, adapterStep] = activation.update.mock
      .calls[0] as AgentToolActivationStep[];
    expect(cliStep.target?.version).toBe("25.0.0");
    expect(adapterStep).toBeNull();
  });

  it("does nothing when the installation already is the target", async () => {
    const f = fixture();
    const managed = location("cli", { version: "2.0.0" });
    f.states.set("codex", state(managed));
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(releaseView("current"));
    vi.spyOn(f.updates, "target").mockImplementation((id) =>
      id === "codex" ? release("2.0.0") : null,
    );
    await f.combinations.change("codex", "update");
    expect(activation.update).not.toHaveBeenCalled();
  });
});

describe("AgentToolCombinations.change steps", () => {
  beforeEach(resetActivation);

  it("keeps an installed adapter and takes the CLI version from its state", async () => {
    const f = fixture();
    f.states.set("codex", state(location("cli", { version: "3.0.0" })));
    f.states.set("codex_acp", state(location("adapter")));
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(
      releaseView("update_available"),
    );
    vi.spyOn(f.updates, "target").mockImplementation((id) =>
      id === "codex_acp" ? release("2.0.1") : null,
    );
    activation.update.mockResolvedValue([]);
    await f.combinations.change("codex_acp", "update");
    const [cliStep, adapterStep] = activation.update.mock
      .calls[0] as AgentToolActivationStep[];
    expect(cliStep.target).toBeNull();
    expect(adapterStep.target).toMatchObject({ cliVersion: "3.0.0" });
  });

  it("leaves an adapter target without a CLI version unchanged", async () => {
    const f = fixture();
    f.states.set("codex_acp", state(location("adapter")));
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(
      releaseView("update_available"),
    );
    vi.spyOn(f.updates, "target").mockImplementation((id) =>
      id === "codex_acp" ? release("2.0.1") : null,
    );
    activation.update.mockResolvedValue([]);
    await f.combinations.change("codex_acp", "update");
    const [, adapterStep] = activation.update.mock
      .calls[0] as AgentToolActivationStep[];
    expect(adapterStep.target).toEqual(release("2.0.1"));
  });

  it("keeps the adapter that is installed but needs no change", async () => {
    const f = fixture();
    f.states.set("codex", state(location("cli", { version: "1.0.0" })));
    f.states.set("codex_acp", state(location("adapter")));
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(
      releaseView("update_available"),
    );
    vi.spyOn(f.updates, "target").mockImplementation((id) =>
      id === "codex" ? release("2.0.0") : null,
    );
    activation.update.mockResolvedValue([]);
    await f.combinations.change("codex", "update");
    const [, adapterStep] = activation.update.mock
      .calls[0] as AgentToolActivationStep[];
    expect(adapterStep.target).toBeNull();
  });

  it("changes only the CLI when the adapter is not installed", async () => {
    const f = fixture();
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(
      releaseView("update_available"),
    );
    vi.spyOn(f.updates, "target").mockImplementation((id) =>
      id === "codex" ? release("2.0.0") : null,
    );
    activation.update.mockResolvedValue([]);
    await f.combinations.change("codex", "update");
    const [, adapterStep] = activation.update.mock
      .calls[0] as AgentToolActivationStep[];
    expect(adapterStep).toBeNull();
  });
});

describe("AgentToolCombinations.change rollback and installation", () => {
  beforeEach(resetActivation);

  it("rolls a combination back after inspecting both tools", async () => {
    const f = fixture();
    activation.rollback.mockResolvedValue([
      activated("codex", location("c")),
      activated("codex_acp", location("a")),
    ]);
    await f.combinations.change("codex", "rollback");
    expect(f.host.inspect).toHaveBeenCalledWith("codex");
    expect(f.host.inspect).toHaveBeenCalledWith("codex_acp");
    expect(f.states.get("codex_acp")).toBeDefined();
  });

  it("rolls a lone tool back", async () => {
    const f = fixture();
    activation.rollback.mockResolvedValue([]);
    await f.combinations.change("node", "rollback");
    expect(f.host.inspect).toHaveBeenCalledTimes(1);
  });

  it("makes the CLI ready before an adapter installation", async () => {
    const f = fixture();
    f.states.set(
      "codex_acp",
      state(null, { ...READY, status: "missing_dependency" }),
    );
    vi.spyOn(f.updates, "target").mockReturnValue(release("2.0.1"));
    activation.update.mockResolvedValue([]);
    await f.combinations.change("codex_acp", "install");
    expect(f.host.ready).toHaveBeenCalledWith("codex");
    const [cliStep, adapterStep] = activation.update.mock
      .calls[0] as AgentToolActivationStep[];
    expect(cliStep.target).toBeNull();
    expect(adapterStep.target).toEqual(release("2.0.1"));
  });

  it("does not install a managed tool that is ready", async () => {
    const f = fixture();
    f.states.set("codex", state(location("cli")));
    await f.combinations.change("codex", "install");
    expect(f.host.ready).not.toHaveBeenCalled();
    expect(activation.update).not.toHaveBeenCalled();
  });
});

describe("AgentToolCombinations.change failures", () => {
  beforeEach(resetActivation);

  it("wraps an unknown failure and records it", async () => {
    const f = fixture();
    vi.mocked(f.host.dependenciesReady).mockRejectedValue(new Error("boom"));
    await expect(
      f.combinations.change("codex", "update"),
    ).rejects.toMatchObject({ diagnostic: "installation_failed" });
    expect(f.operations.get("codex")?.diagnostic).toBe("installation_failed");
    expect(f.release).not.toHaveBeenCalled();
  });

  it("passes a readiness failure through with its diagnostic", async () => {
    const f = fixture();
    const failure = new AgentToolReadinessError(
      "codex",
      "failed",
      "update_not_checked",
    );
    vi.mocked(f.host.dependenciesReady).mockRejectedValue(failure);
    await expect(f.combinations.change("codex", "update")).rejects.toBe(
      failure,
    );
    expect(f.operations.get("codex")?.diagnostic).toBe("update_not_checked");
  });

  it("records an unknown failure outside the work as a failed installation", async () => {
    const f = fixture();
    vi.mocked(f.host.exclusive).mockRejectedValue(new Error("lock"));
    await expect(f.combinations.change("node", "update")).rejects.toThrow(
      "lock",
    );
    expect(f.operations.get("node")?.diagnostic).toBe("installation_failed");
  });

  it("reports an interrupted change on shutdown", async () => {
    const f = fixture();
    vi.mocked(f.host.dependenciesReady).mockRejectedValue(new Error("abort"));
    f.controller.abort();
    await expect(f.combinations.change("codex", "update")).rejects.toThrow();
    expect(f.operations.get("codex")?.diagnostic).toBe("update_interrupted");
  });

  it("releases the lock when the work fails", async () => {
    const f = fixture();
    activation.update.mockRejectedValue(new Error("x"));
    vi.spyOn(f.updates, "hasSearched").mockReturnValue(true);
    vi.spyOn(f.updates, "view").mockReturnValue(
      releaseView("update_available"),
    );
    vi.spyOn(f.updates, "target").mockReturnValue(release("9.0.0"));
    await expect(f.combinations.change("node", "update")).rejects.toThrow();
    expect(f.release).toHaveBeenCalledOnce();
  });
});
