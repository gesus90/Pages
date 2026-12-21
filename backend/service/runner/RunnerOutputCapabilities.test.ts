import { describe, expect, it, vi } from "vitest";

import {
  requireRunnerOutputExecutor,
  supportsRunnerAntigravity,
} from "./RunnerOutputCapabilities";

import type { RunnerExecution } from "@/definition/RunnerExecution";

type Input = Parameters<typeof requireRunnerOutputExecutor>[0];

// An older release is admitted so the Antigravity gate can be reached.
vi.mock("@/definition/RunnerMaintenance", () => ({
  SUPPORTED_RUNNER_RELEASES: ["1.30.0", "1.13.0"],
}));

const release = "1.30.0";

function execution(
  program: unknown,
  resultPayloadVersion: number | undefined = 1,
): RunnerExecution {
  return { program, resultPayloadVersion } as unknown as RunnerExecution;
}

const cli = { kind: "cli", route: { tool: "codex" } };

function input(overrides: Partial<Input>): Input {
  return {
    execution: execution(cli),
    executionLeaseVersion: 1,
    isOnline: true,
    hasCommunication: true,
    hasExactPayload: true,
    hasOutputJournal: true,
    hasLiveHistory: true,
    runnerVersion: release,
    ...overrides,
  };
}

function codeOf(candidate: Input): string | null {
  try {
    requireRunnerOutputExecutor(candidate);
    return null;
  } catch (error: unknown) {
    return (error as { code: string }).code;
  }
}

describe("requireRunnerOutputExecutor", () => {
  it("accepts a fully capable runner", () => {
    expect(codeOf(input({}))).toBeNull();
  });

  it("requires a supported release", () => {
    expect(codeOf(input({ runnerVersion: undefined }))).toBe(
      "plan_runner_update_required",
    );
  });

  it("requires the runner to be online", () => {
    expect(codeOf(input({ isOnline: false }))).toBe("plan_remote_unavailable");
  });

  it("requires lease and communication for an execution", () => {
    expect(codeOf(input({ executionLeaseVersion: undefined }))).toBe(
      "plan_runner_update_required",
    );
    expect(codeOf(input({ hasCommunication: false }))).toBe(
      "plan_runner_update_required",
    );
  });

  it("skips further checks without an execution or a CLI program", () => {
    expect(codeOf(input({ execution: undefined }))).toBeNull();
    expect(
      codeOf(input({ execution: execution({ kind: "script" }) })),
    ).toBeNull();
  });

  it("requires a newer runner for Antigravity", () => {
    const antigravity = execution({
      kind: "cli",
      route: { tool: "antigravity" },
    });
    expect(
      codeOf(input({ execution: antigravity, runnerVersion: "1.13.0" })),
    ).toBe("antigravity_runner_update_required");
  });

  it("lets a current runner route Antigravity", () => {
    const antigravity = execution({
      kind: "cli",
      route: { tool: "antigravity" },
    });
    expect(codeOf(input({ execution: antigravity }))).toBeNull();
  });

  it("requires the exact payload", () => {
    expect(codeOf(input({ execution: execution(cli, 2) }))).toBe(
      "plan_runner_payload_update_required",
    );
    expect(codeOf(input({ hasExactPayload: false }))).toBe(
      "plan_runner_payload_update_required",
    );
  });

  it("requires output journal and live history", () => {
    expect(codeOf(input({ hasOutputJournal: false }))).toBe(
      "plan_runner_update_required",
    );
    expect(codeOf(input({ hasLiveHistory: false }))).toBe(
      "plan_runner_update_required",
    );
  });
});

describe("supportsRunnerAntigravity", () => {
  it.each([
    ["1.25.5", true],
    ["1.26.0", true],
    ["2.0.0", true],
    ["1.25.4", false],
    ["1.14.0", false],
    ["1.25", false],
    ["", false],
    [undefined, false],
  ])("evaluates %s", (version, expected) => {
    expect(supportsRunnerAntigravity(version)).toBe(expected);
  });
});
