import { readFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { hasInactiveRecordedUnit } from "@/backend/agents/cli/CliWorkerUnit";
import { logCaughtError } from "@/backend/logging/Logger";
import { LOCAL_RUNNER_CONNECTION_ID } from "@/backend/service/runner/LocalRunnerIdentity";

import { probeRunnerJobHost } from "./AgentPlanRunnerHostProbe";

vi.mock("node:fs/promises", () => ({ readFile: vi.fn() }));
vi.mock("@/backend/agents/cli/CliWorkerUnit", () => ({
  hasInactiveRecordedUnit: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

const JOB = "00000000-0000-4000-8000-000000000001";
const LAUNCH = { processId: 42, identity: "boot:777" };

/** A `/proc/<pid>/stat` line whose start time is the twentieth field after the name. */
function statLine(state: string, start = "777"): string {
  const fields = [state, ...Array.from({ length: 18 }, () => "0"), start];
  return `42 (a ) b) ${fields.join(" ")}`;
}

function procReads(stat: string): void {
  vi.mocked(readFile).mockImplementation(async (path) =>
    String(path).endsWith("boot_id") ? "boot\n" : stat,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(hasInactiveRecordedUnit).mockResolvedValue(true);
  procReads(statLine("S"));
});

describe("probeRunnerJobHost", () => {
  it("checks nothing for a runner on another host", async () => {
    expect(await probeRunnerJobHost("remote", JOB, LAUNCH)).toEqual({
      process: "not_checked",
      scope: "not_checked",
    });
    expect(readFile).not.toHaveBeenCalled();
    expect(hasInactiveRecordedUnit).not.toHaveBeenCalled();
  });

  it("sees a live process and an ended scope", async () => {
    expect(
      await probeRunnerJobHost(LOCAL_RUNNER_CONNECTION_ID, JOB, LAUNCH),
    ).toEqual({ process: "alive", scope: "ended" });
    expect(hasInactiveRecordedUnit).toHaveBeenCalledWith(
      `pages-runner-job-${JOB}.scope`,
    );
    expect(hasInactiveRecordedUnit).toHaveBeenCalledWith(
      `pages-runner-${JOB}.scope`,
    );
  });

  it.each([`pages-runner-job-${JOB}.scope`, `pages-runner-${JOB}.scope`])(
    "sees the job alive while only %s is active",
    async (active) => {
      vi.mocked(hasInactiveRecordedUnit).mockImplementation(
        async (unit) => unit !== active,
      );
      const state = await probeRunnerJobHost(
        LOCAL_RUNNER_CONNECTION_ID,
        JOB,
        LAUNCH,
      );
      expect(state.scope).toBe("alive");
    },
  );

  it("takes one active scope over a failed read of the other", async () => {
    vi.mocked(hasInactiveRecordedUnit).mockImplementation(async (unit) => {
      if (unit === `pages-runner-job-${JOB}.scope`) throw new Error("denied");
      return false;
    });
    const state = await probeRunnerJobHost(
      LOCAL_RUNNER_CONNECTION_ID,
      JOB,
      LAUNCH,
    );
    expect(state.scope).toBe("alive");
    expect(logCaughtError).not.toHaveBeenCalled();
  });

  it("claims no end when one scope cannot be read", async () => {
    vi.mocked(hasInactiveRecordedUnit).mockImplementation(async (unit) => {
      if (unit === `pages-runner-${JOB}.scope`) throw new Error("denied");
      return true;
    });
    const state = await probeRunnerJobHost(
      LOCAL_RUNNER_CONNECTION_ID,
      JOB,
      LAUNCH,
    );
    expect(state.scope).toBe("not_checked");
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });
});

describe("probeRunnerJobHost process state", () => {
  it.each([
    ["a reused process number", statLine("S", "778")],
    ["a zombie", statLine("Z")],
    ["a dead process", statLine("X")],
  ])("counts %s as ended", async (name, stat) => {
    procReads(stat);
    vi.mocked(hasInactiveRecordedUnit).mockResolvedValue(false);
    expect(
      await probeRunnerJobHost(LOCAL_RUNNER_CONNECTION_ID, JOB, LAUNCH),
    ).toEqual({ process: "ended", scope: "alive" });
  });

  it("does not take a truncated record for the launched process", async () => {
    procReads("42 (a) S");
    const state = await probeRunnerJobHost(
      LOCAL_RUNNER_CONNECTION_ID,
      JOB,
      LAUNCH,
    );
    expect(state.process).toBe("ended");
  });

  it.each(["ENOENT", "ESRCH"])(
    "counts a process gone with %s as ended",
    async (code) => {
      vi.mocked(readFile).mockRejectedValue(
        Object.assign(new Error("gone"), { code }),
      );
      const state = await probeRunnerJobHost(
        LOCAL_RUNNER_CONNECTION_ID,
        JOB,
        LAUNCH,
      );
      expect(state.process).toBe("ended");
      expect(logCaughtError).not.toHaveBeenCalled();
    },
  );

  it.each([
    Object.assign(new Error("denied"), { code: "EACCES" }),
    new Error("no code"),
    null,
    "text",
  ])("claims nothing when a probe fails with %s", async (failure) => {
    vi.mocked(readFile).mockRejectedValue(failure);
    vi.mocked(hasInactiveRecordedUnit).mockRejectedValue(failure);
    expect(
      await probeRunnerJobHost(LOCAL_RUNNER_CONNECTION_ID, JOB, LAUNCH),
    ).toEqual({ process: "not_checked", scope: "not_checked" });
    expect(logCaughtError).toHaveBeenCalledTimes(2);
  });

  it.each([null, "not-a-job-identifier"])(
    "checks no scope for job %s and no process without a launch",
    async (jobId) => {
      expect(
        await probeRunnerJobHost(LOCAL_RUNNER_CONNECTION_ID, jobId, undefined),
      ).toEqual({ process: "not_checked", scope: "not_checked" });
      expect(hasInactiveRecordedUnit).not.toHaveBeenCalled();
    },
  );
});
