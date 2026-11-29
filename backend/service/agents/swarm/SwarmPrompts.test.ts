import { describe, expect, it } from "vitest";

import {
  swarmMainPrompt,
  swarmMainReminder,
  swarmToolNamer,
  swarmWorkerPrompt,
} from "./SwarmPrompts";

import type { AgentPlanSwarmRun } from "@/definition/AgentPlanSwarmRun";
import type { SwarmMainPromptInput } from "./SwarmPrompts";

const plain = swarmToolNamer("codex");

function view(tasks: unknown[] = []): AgentPlanSwarmRun {
  return {
    workers: [{ id: "H1", provider: "codex", model: "m", access: "write" }],
    tasks,
  } as unknown as never;
}

function main(overrides: Partial<SwarmMainPromptInput> = {}): string {
  return swarmMainPrompt({
    task: "Do it",
    toolName: plain,
    instruction: null,
    view: view(),
    isResumed: false,
    memory: null,
    ...overrides,
  });
}

describe("swarmToolNamer", () => {
  it("names tools the way each runner lists them", () => {
    expect(swarmToolNamer("opencode")("t")).toBe("pages_t");
    expect(swarmToolNamer("openrouter")("t")).toBe("pages_t");
    expect(swarmToolNamer("claude_code")("t")).toBe("mcp__pages__t");
    expect(swarmToolNamer("antigravity")("t")).toBe("mcp_pages_t");
    expect(plain("t")).toBe("t");
  });
});

describe("swarmMainPrompt", () => {
  it("lists task, helpers and tools without memory or resume", () => {
    const prompt = main();

    expect(prompt).toContain("## Task\nDo it");
    expect(prompt).toContain("- H1: codex · m · write");
    expect(prompt).toContain("- swarm_assign:");
    expect(prompt).not.toContain("## Additional instruction");
    expect(prompt).not.toContain("## Shared memory");
    expect(prompt).not.toContain("## Resumed run");
  });

  it("adds the instruction and the memory block", () => {
    const prompt = main({ instruction: "Be brief", memory: "MEMBLOCK" });

    expect(prompt).toContain("## Additional instruction\nBe brief");
    expect(prompt).toContain("## Shared memory");
    expect(prompt).toContain("MEMBLOCK");
  });

  it("adds shared memory rules without a block for an empty block", () => {
    const prompt = main({ memory: "" });

    expect(prompt).toContain("## Shared memory");
    expect(prompt).not.toContain("MEMBLOCK");
  });

  it("shows the stored board of a resumed run", () => {
    const tasks = [
      {
        id: "T1",
        status: "done",
        scope: ["src"],
        instruction: "x".repeat(400),
        result: "ok",
      },
      { id: "T2", status: "open", scope: [], instruction: "y", result: null },
    ];

    const prompt = main({ isResumed: true, view: view(tasks) });

    expect(prompt).toContain("## Resumed run");
    expect(prompt).toContain(
      `- T1 [done] src: ${"x".repeat(300)}\n  Result: ok`,
    );
    expect(prompt).toContain("- T2 [open] no area: y");
  });

  it("says no subtask exists on an empty resumed board", () => {
    expect(main({ isResumed: true })).toContain(
      "No subtask was handed out yet.",
    );
  });
});

describe("swarmMainReminder", () => {
  it("shows the board and an optional memory block", () => {
    expect(swarmMainReminder(view(), plain)).toMatch(
      /^The swarm has not ended yet\./,
    );
    expect(swarmMainReminder(view(), plain, "NEW")).toMatch(/^NEW\n\n/);
  });
});

describe("swarmWorkerPrompt", () => {
  const task = (scope: string[]): never =>
    ({ id: "T1", instruction: "Fix", scope }) as unknown as never;
  const base = { workerId: "H1", instruction: null, toolName: plain };

  it("names the area of a helper", () => {
    const prompt = swarmWorkerPrompt({ ...base, task: task(["src", "lib"]) });

    expect(prompt).toContain("write only in your area: src, lib");
    expect(prompt).not.toContain("## Shared instruction");
    expect(prompt).not.toContain("## Shared memory");
  });

  it("asks a helper without area to lock and adds the shared instruction", () => {
    const prompt = swarmWorkerPrompt({
      ...base,
      task: task([]),
      instruction: "Shared",
    });

    expect(prompt).toContain("You have no area");
    expect(prompt).toContain("## Shared instruction\nShared");
  });

  it("opens a further subtask with the new memory entries", () => {
    const withBlock = swarmWorkerPrompt({
      ...base,
      task: task([]),
      memory: { block: "NEWS", isFirst: false, canPublish: true },
    });
    const withoutBlock = swarmWorkerPrompt({
      ...base,
      task: task([]),
      memory: { block: "", isFirst: false, canPublish: true },
    });

    expect(withBlock).toMatch(/^NEWS\n\n/);
    expect(withBlock).not.toContain("## Shared memory");
    expect(withoutBlock).toMatch(/^You are helper/);
  });

  it("names the memory rules in the first subtask", () => {
    const publishing = swarmWorkerPrompt({
      ...base,
      task: task([]),
      memory: { block: "SNAP", isFirst: true, canPublish: true },
    });
    const reading = swarmWorkerPrompt({
      ...base,
      task: task([]),
      memory: { block: "", isFirst: true, canPublish: false },
    });

    expect(publishing).toContain("- Publish with swarm_memory_publish");
    expect(publishing).toContain("SNAP");
    expect(reading).toContain("You only read the shared memory");
    expect(reading).not.toContain("SNAP");
  });
});
