import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";
import { logCaughtError } from "@/backend/logging/Logger";

import {
  hasEndedWithReboot,
  predatesBoot,
  readBootTime,
} from "./AgentPlanBootBoundary";
import {
  FIXTURE_START,
  loopIteration,
  loopRun,
  remoteExecution,
  runOf,
  scriptRun,
  sessionRecord,
  stepResult,
} from "./AgentPlanRecoveryTestFixture";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function remoteStep(): AgentPlanStepResult {
  return stepResult({
    remote: {
      jobId: "00000000-0000-4000-8000-000000000010",
      sessionId: "00000000-0000-4000-8000-000000000011",
      status: "lost",
      startedAt: null,
      endedAt: null,
      closeout: "confirmed",
    },
  });
}

const BOOT_TIME = Date.parse("2026-06-01T00:00:00.000Z");
const BEFORE_BOOT = "2026-05-01T00:00:00.000Z";
const AFTER_BOOT = "2026-07-01T00:00:00.000Z";

describe("readBootTime", () => {
  let root = "";

  beforeAll(async () => {
    const parent = pagesTempDirectory("boot-boundary-test");
    await mkdir(parent, { recursive: true });
    root = await mkdtemp(path.join(parent, "proc-"));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeStat(text: string): Promise<void> {
    await writeFile(path.join(root, "stat"), text);
  }

  it("reads the boot time in milliseconds from the btime line", async () => {
    await writeStat("cpu 1 2 3\nbtime  1780000000 \nprocesses 9\n");

    await expect(readBootTime(root)).resolves.toBe(1_780_000_000_000);
  });

  it("refuses a file without a btime line", async () => {
    await writeStat("cpu 1 2 3\n");

    await expect(readBootTime(root)).rejects.toThrow("Boot time unavailable");
  });

  it("refuses a boot time that is no positive integer", async () => {
    await writeStat("btime 0\n");
    await expect(readBootTime(root)).rejects.toThrow("Boot time unavailable");

    await writeStat("btime soon\n");
    await expect(readBootTime(root)).rejects.toThrow("Boot time unavailable");
  });

  it("fails when the file cannot be read", async () => {
    await expect(readBootTime(path.join(root, "missing"))).rejects.toThrow();
  });
});

describe("predatesBoot", () => {
  const started = { startedAt: BEFORE_BOOT };

  it("never proves anything for an active run", () => {
    const run = runOf({ status: "running", startedAt: BEFORE_BOOT });

    expect(predatesBoot(run, BOOT_TIME)).toBe(false);
  });

  it("keeps the full check for remote work", () => {
    const execution = stepResult({ execution: remoteExecution() });
    const progress = remoteStep();

    expect(
      predatesBoot(runOf({ ...started, steps: [execution] }), BOOT_TIME),
    ).toBe(false);
    expect(
      predatesBoot(runOf({ ...started, steps: [progress] }), BOOT_TIME),
    ).toBe(false);
  });

  it("keeps the full check for a process without a recorded start", () => {
    const session = stepResult({
      id: "session",
      session: sessionRecord({ startedAt: null }),
    });
    const quiet = stepResult({ id: "quiet", session: null });

    expect(
      predatesBoot(runOf({ ...started, steps: [session] }), BOOT_TIME),
    ).toBe(false);
    expect(predatesBoot(runOf({ ...started, steps: [quiet] }), BOOT_TIME)).toBe(
      true,
    );
  });

  it("accepts a run whose every start precedes the boot", () => {
    const loop = loopRun({
      startedAt: null,
      iterations: [
        loopIteration({
          startedAt: BEFORE_BOOT,
          nodes: [
            stepResult({
              session: sessionRecord({ startedAt: BEFORE_BOOT }),
            }),
          ],
        }),
      ],
    });
    const step = stepResult({
      id: "script",
      script: scriptRun({ startedAt: BEFORE_BOOT }),
    });

    expect(
      predatesBoot(
        runOf({ ...started, steps: [step], loops: [loop] }),
        BOOT_TIME,
      ),
    ).toBe(true);
  });

  it("accepts a run without steps and loops", () => {
    expect(predatesBoot(runOf(started), BOOT_TIME)).toBe(true);
  });

  it("refuses a start after the boot, also inside a loop", () => {
    const loop = loopRun({
      startedAt: AFTER_BOOT,
      iterations: [loopIteration({ startedAt: BEFORE_BOOT })],
    });

    expect(predatesBoot(runOf(started), 0)).toBe(false);
    expect(predatesBoot(runOf({ ...started, loops: [loop] }), BOOT_TIME)).toBe(
      false,
    );
  });

  it("refuses a start that is no date", () => {
    expect(predatesBoot(runOf({ startedAt: "yesterday" }), BOOT_TIME)).toBe(
      false,
    );
  });
});

describe("hasEndedWithReboot", () => {
  const ended = runOf({ startedAt: BEFORE_BOOT });

  it("is false for an active run without reading the boot time", async () => {
    const bootTime = vi.fn(async () => BOOT_TIME);

    await expect(
      hasEndedWithReboot(runOf({ status: "paused" }), bootTime),
    ).resolves.toBe(false);
    expect(bootTime).not.toHaveBeenCalled();
  });

  it("is false for remote work without reading the boot time", async () => {
    const bootTime = vi.fn(async () => BOOT_TIME);
    const run = runOf({
      steps: [stepResult({ execution: remoteExecution() })],
    });

    await expect(hasEndedWithReboot(run, bootTime)).resolves.toBe(false);
    expect(bootTime).not.toHaveBeenCalled();
  });

  it("is false for remote progress without an execution record", async () => {
    const bootTime = vi.fn(async () => BOOT_TIME);

    await expect(
      hasEndedWithReboot(runOf({ steps: [remoteStep()] }), bootTime),
    ).resolves.toBe(false);
    expect(bootTime).not.toHaveBeenCalled();
  });

  it("proves the end for a run that predates the boot", async () => {
    await expect(
      hasEndedWithReboot(ended, async () => BOOT_TIME),
    ).resolves.toBe(true);
  });

  it("proves nothing when the boot time cannot be read", async () => {
    const failure = new Error("unreadable");

    await expect(
      hasEndedWithReboot(ended, async () => {
        throw failure;
      }),
    ).resolves.toBe(false);
    expect(logCaughtError).toHaveBeenCalledWith(
      "AgentPlanBootBoundary",
      failure,
    );
  });

  it("reads the kernel boot time by default", async () => {
    const run = runOf({ startedAt: FIXTURE_START });

    await expect(hasEndedWithReboot(run)).resolves.toEqual(expect.any(Boolean));
  });
});
