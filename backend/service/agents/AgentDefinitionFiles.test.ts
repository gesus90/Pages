import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  logDiagnostic: vi.fn(),
  logCaughtError: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", async (original) => {
  const actual = await original<Record<string, unknown>>();
  return {
    ...actual,
    logDiagnostic: mocks.logDiagnostic,
    logCaughtError: mocks.logCaughtError,
  };
});

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";
import { AgentError } from "@/backend/error/AgentErrors";
import { emptyAgentConfiguration } from "@/definition/AgentConfiguration";

import {
  AgentDefinitionFiles,
  renderAgentDefinition,
} from "./AgentDefinitionFiles";

import type { AgentProfileRepository } from "@/backend/database/repositories/agent/AgentProfileRepository";
import type { AgentProfile } from "@/definition/AgentProfile";

const TEMP_ROOT = pagesTempDirectory("agent-definition-files-test");

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "agent-1",
    name: "  Helper\n Agent ",
    connectionId: "c1",
    model: "m1",
    reasoningEffort: null,
    isActive: true,
    purposes: ["agent"],
    targets: [],
    configuration: emptyAgentConfiguration(),
    revision: 3,
    ...overrides,
  };
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error: unknown) {
    return error instanceof AgentError ? error.code : "other";
  }
  return "none";
}

let directory = "";

beforeEach(async () => {
  vi.clearAllMocks();
  await mkdir(TEMP_ROOT, { recursive: true });
  directory = await mkdtemp(path.join(TEMP_ROOT, "case-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("renderAgentDefinition", () => {
  it("renders a heading, the identifier and the sanitized definition", () => {
    const text = renderAgentDefinition(profile());
    expect(text.startsWith("# Helper Agent\n\nAgent-ID: agent-1\n")).toBe(true);
    expect(text).toContain("## Definition\n\n```json\n");
    expect(text).toContain('"revision": 3');
  });
});

describe("read", () => {
  it("reads the definition back from the written file", async () => {
    const files = new AgentDefinitionFiles(directory);
    await files.write(profile());
    const document = await files.read("agent-1");
    expect(document).toMatchObject({
      agentId: "agent-1",
      revision: 3,
      path: path.join(directory, "agent-1", "AGENT.md"),
    });
    expect(document.configuration.scope).toBe("person");
  });

  it("refuses a missing file and an invalid identifier", async () => {
    const files = new AgentDefinitionFiles(directory);
    expect(await codeOf(files.read("missing"))).toBe("plan_definition_changed");
    expect(await codeOf(files.read("../x"))).toBe("profile_invalid");
  });

  async function readText(text: string): Promise<string> {
    const files = new AgentDefinitionFiles(directory);
    await mkdir(path.join(directory, "agent-1"), { recursive: true });
    await writeFile(path.join(directory, "agent-1", "AGENT.md"), text);
    return codeOf(files.read("agent-1"));
  }

  function wrap(json: string): string {
    return `# T\n\n## Definition\n\n\`\`\`json\n${json}\n\`\`\`\n`;
  }

  it("refuses text without a valid definition", async () => {
    const configuration = JSON.stringify(emptyAgentConfiguration());
    expect(await readText("no definition")).toBe("plan_definition_changed");
    expect(await readText("## Definition\n\n```json\n{}")).toBe(
      "plan_definition_changed",
    );
    expect(await readText(wrap("{not json"))).toBe("plan_definition_changed");
    expect(await readText(wrap('{"agentId": 5}'))).toBe(
      "plan_definition_changed",
    );
    expect(await readText(wrap(`{"agentId":"agent-1","revision":"x"}`))).toBe(
      "plan_definition_changed",
    );
    expect(await readText(wrap(`{"agentId":"agent-1","revision":1.5}`))).toBe(
      "plan_definition_changed",
    );
    expect(await readText(wrap('{"agentId":"agent-1"}'))).toBe(
      "plan_definition_changed",
    );
    expect(
      await readText(
        wrap(`{"agentId":"other","configuration":${configuration}}`),
      ),
    ).toBe("plan_definition_changed");
  });

  it("defaults a missing revision to one", async () => {
    const configuration = JSON.stringify(emptyAgentConfiguration());
    await mkdir(path.join(directory, "agent-1"), { recursive: true });
    await writeFile(
      path.join(directory, "agent-1", "AGENT.md"),
      `# T\n\n## Definition\n\n\`\`\`json\n{"agentId":"agent-1","configuration":${configuration}}\n\`\`\`\n`,
    );
    const document = await new AgentDefinitionFiles(directory).read("agent-1");
    expect(document.revision).toBe(1);
  });
});

describe("holds", () => {
  it("blocks deletion while held and repairs the file on release", async () => {
    const stored = profile();
    const files = new AgentDefinitionFiles(directory, async () => [stored]);
    const release = await files.hold(["agent-1"]);
    expect(
      await codeOf(
        Promise.resolve().then(() => files.assertMutable("agent-1")),
      ),
    ).toBe("profile_running");
    files.assertMutable("other");
    await rm(path.join(directory, "agent-1"), { recursive: true, force: true });
    await release();
    expect(
      await readFile(path.join(directory, "agent-1", "AGENT.md"), "utf8"),
    ).toContain("Agent-ID: agent-1");
    files.assertMutable("agent-1");
    await release();
  });

  it("holds without a loader and refreshes only unheld listed agents", async () => {
    const plain = new AgentDefinitionFiles(directory);
    const release = await plain.hold(["agent-1"]);
    await release();
    const files = new AgentDefinitionFiles(directory, async () => [
      profile(),
      profile({ id: "agent-2" }),
    ]);
    const first = await files.hold(["agent-1"]);
    const second = await files.hold(["agent-1"]);
    expect(
      await readFile(path.join(directory, "agent-1", "AGENT.md"), "utf8"),
    ).toContain("agent-1");
    await expect(
      readFile(path.join(directory, "agent-2", "AGENT.md"), "utf8"),
    ).rejects.toThrow();
    await first();
    await second();
  });

  it("reports a failing check after a run without throwing", async () => {
    let calls = 0;
    const files = new AgentDefinitionFiles(directory, async () => {
      calls += 1;
      if (calls > 1) throw new Error("load failed");
      return [];
    });
    const release = await files.hold(["agent-1"]);
    await release();
    expect(mocks.logDiagnostic).toHaveBeenCalledWith(
      "AgentDefinitionFiles",
      "error",
      expect.stringContaining("check"),
      expect.any(Error),
    );
  });

  it("refuses an invalid identifier before reserving", async () => {
    const files = new AgentDefinitionFiles(directory);
    expect(await codeOf(files.hold(["a/b"]))).toBe("profile_invalid");
  });
});

describe("writes", () => {
  it("skips a definition that is no agent and reports an unwritable folder", async () => {
    const chatOnly = profile({ purposes: ["chat"] });
    await new AgentDefinitionFiles(directory).write(chatOnly);
    await expect(
      readFile(path.join(directory, "agent-1", "AGENT.md"), "utf8"),
    ).rejects.toThrow();
    const blocked = path.join(directory, "blocked");
    await writeFile(blocked, "file");
    await new AgentDefinitionFiles(blocked).restore([profile()]);
    expect(mocks.logDiagnostic).toHaveBeenCalledWith(
      "AgentDefinitionFiles",
      "error",
      expect.stringContaining("write"),
      expect.anything(),
    );
  });

  it("refuses to write a held agent", async () => {
    const files = new AgentDefinitionFiles(directory);
    await files.hold(["agent-1"]);
    expect(await codeOf(files.write(profile()))).toBe("profile_running");
  });

  it("restores unheld agents only", async () => {
    const files = new AgentDefinitionFiles(directory);
    await files.hold(["agent-1"]);
    await files.restore([profile(), profile({ id: "agent-2" })]);
    await expect(
      readFile(path.join(directory, "agent-1", "AGENT.md"), "utf8"),
    ).rejects.toThrow();
    expect(
      await readFile(path.join(directory, "agent-2", "AGENT.md"), "utf8"),
    ).toContain("agent-2");
  });
});

describe("repository operations", () => {
  function repository(stored: readonly AgentProfile[]): {
    repository: AgentProfileRepository;
    save: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    removeWithReferences: ReturnType<typeof vi.fn>;
  } {
    const save = vi.fn(async () => {});
    const remove = vi.fn(async () => {});
    const removeWithReferences = vi.fn(async () => {});
    return {
      save,
      remove,
      removeWithReferences,
      repository: {
        save,
        remove,
        removeWithReferences,
        list: async () => stored,
      } as unknown as AgentProfileRepository,
    };
  }

  it("saves the definition and writes the persisted copy", async () => {
    const fake = repository([profile({ revision: 9 })]);
    const files = new AgentDefinitionFiles(directory);
    const journal = vi.fn(async () => {});
    await files.save(profile(), fake.repository, journal);
    expect(fake.save).toHaveBeenCalledWith(expect.anything(), journal);
    expect(
      await readFile(path.join(directory, "agent-1", "AGENT.md"), "utf8"),
    ).toContain('"revision": 9');
  });

  it("reports a persisted definition that cannot be found", async () => {
    const fake = repository([]);
    expect(
      await codeOf(
        new AgentDefinitionFiles(directory).save(profile(), fake.repository),
      ),
    ).toBe("profile_not_found");
  });

  it("removes an agent unless it is held", async () => {
    const fake = repository([]);
    const files = new AgentDefinitionFiles(directory);
    await files.remove("agent-1", fake.repository);
    expect(fake.remove).toHaveBeenCalledWith("agent-1", {});
    await files.removeWithReferences("agent-1", fake.repository);
    expect(fake.removeWithReferences).toHaveBeenCalledWith("agent-1");
    await files.hold(["agent-1"]);
    expect(await codeOf(files.remove("agent-1", fake.repository))).toBe(
      "profile_running",
    );
    expect(
      await codeOf(files.removeWithReferences("agent-1", fake.repository)),
    ).toBe("profile_running");
  });
});
