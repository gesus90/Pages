import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  planStepDirectory,
  readPlanSnapshot,
} from "@/backend/service/agents/AgentPlanSnapshot";

import { LOCAL_RUNNER_CONNECTION_ID } from "./LocalRunnerIdentity";
import { RunnerManagedGitHub } from "./RunnerManagedGitHub";

import type { RunnerJob } from "@/definition/RunnerProtocol";

vi.mock("@/backend/agents/cli/CliLocator", () => ({
  CliLocator: class {
    /** Resolves every binary below a fixed directory. */
    public async locate(binary: string): Promise<{ path: string }> {
      return { path: `/located/${binary}` };
    }
  },
}));

vi.mock("@/backend/service/agents/AgentPlanSnapshot", () => ({
  readPlanSnapshot: vi.fn(),
  planStepDirectory: vi.fn(),
}));

type GitHubDependencies = ConstructorParameters<typeof RunnerManagedGitHub>[0];
type Mock = ReturnType<typeof vi.fn<(...args: never[]) => unknown>>;

interface Doubles {
  readonly github: RunnerManagedGitHub;
  readonly find: Mock;
  readonly snapshot: Mock;
  readonly prepare: Mock;
  readonly cleanupRunner: Mock;
  readonly resolve: Mock;
  readonly resolveBridge: Mock;
  readonly cleanup: Mock;
}

function setup(): Doubles {
  const find = vi
    .fn()
    .mockResolvedValue({ id: "run-1", userId: "u1", planId: "p1" });
  const snapshot = vi.fn().mockResolvedValue({});
  const cleanup = vi.fn().mockResolvedValue(undefined);
  const prepare = vi.fn().mockResolvedValue({
    environment: { PATH: "/helpers/bin:/usr/bin", TOKEN_FILE: "/t" },
    secrets: ["secret"],
    cleanup,
  });
  const cleanupRunner = vi.fn().mockResolvedValue(undefined);
  const resolve = vi.fn().mockResolvedValue({ status: "available" });
  const resolveBridge = vi.fn().mockResolvedValue("bridge");
  const dependencies = {
    runs: { find, snapshot },
    credentials: { prepare, cleanupRunner },
    projects: { resolve, resolveBridge },
  } as unknown as GitHubDependencies;
  return {
    github: new RunnerManagedGitHub(dependencies),
    find,
    snapshot,
    prepare,
    cleanupRunner,
    resolve,
    resolveBridge,
    cleanup,
  };
}

function yoloJob(overrides: Record<string, unknown> = {}): RunnerJob {
  return {
    jobId: "job-1",
    sessionId: "s",
    status: "running",
    plan: { runId: "run-1", stepId: "step", planId: "p1" },
    execution: {
      workspace: "/work",
      program: {
        kind: "cli",
        access: "yolo",
        route: { connectionId: LOCAL_RUNNER_CONNECTION_ID },
      },
    },
    ...overrides,
  } as unknown as RunnerJob;
}

function withProgram(program: Record<string, unknown>): RunnerJob {
  return yoloJob({ execution: { workspace: "/work", program } });
}

function stepSnapshot(groupId?: string): void {
  vi.mocked(readPlanSnapshot).mockReturnValue({
    steps: [{ step: { id: "step" }, groupId }],
  } as unknown as ReturnType<typeof readPlanSnapshot>);
}

beforeEach(() => {
  vi.mocked(readPlanSnapshot).mockReset();
  vi.mocked(planStepDirectory).mockReset();
  vi.mocked(planStepDirectory).mockReturnValue({
    path: "/work",
  } as unknown as ReturnType<typeof planStepDirectory>);
  stepSnapshot();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("RunnerManagedGitHub context", () => {
  it("provides nothing outside local yolo CLI jobs", async () => {
    const doubles = setup();
    const others = [
      yoloJob({ execution: undefined }),
      withProgram({ kind: "script" }),
      withProgram({
        kind: "cli",
        access: "read_only",
        route: { connectionId: LOCAL_RUNNER_CONNECTION_ID },
      }),
      withProgram({
        kind: "cli",
        access: "yolo",
        route: { connectionId: "x" },
      }),
    ];

    for (const other of others)
      await expect(doubles.github.context(other)).resolves.toEqual({});
    expect(doubles.find).not.toHaveBeenCalled();
  });

  it("splits the helper path from the environment", async () => {
    vi.stubEnv("PATH", "/usr/bin");
    const doubles = setup();

    await expect(doubles.github.context(yoloJob())).resolves.toEqual({
      environment: { TOKEN_FILE: "/t" },
      secrets: ["secret"],
      pathPrefix: "/helpers/bin",
    });
    expect(doubles.prepare).toHaveBeenCalledWith({
      instanceId: "job-1",
      runner: true,
      access: { status: "available" },
      gh: "/located/gh",
      bridge: "bridge",
      searchPath: "/usr/bin",
    });
    expect(doubles.resolveBridge).toHaveBeenCalledWith(
      "u1",
      { path: "/work" },
      { planId: "p1", stepId: "step" },
    );
  });

  it("prepares each job once", async () => {
    const doubles = setup();

    await doubles.github.context(yoloJob());
    await doubles.github.context(yoloJob());

    expect(doubles.prepare).toHaveBeenCalledTimes(1);
  });

  it("tolerates a prepared access without path or secrets", async () => {
    vi.stubEnv("PATH", undefined);
    const doubles = setup();
    doubles.prepare.mockResolvedValue({ environment: {}, cleanup: vi.fn() });
    doubles.resolve.mockResolvedValue({ status: "unavailable", reason: "x" });

    await expect(doubles.github.context(yoloJob())).resolves.toEqual({
      environment: {},
      secrets: [],
      pathPrefix: undefined,
    });
    expect(doubles.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ gh: null, searchPath: "/usr/bin:/bin" }),
    );
  });

  it("forgets a failed preparation so that it can be retried", async () => {
    const doubles = setup();
    doubles.prepare.mockRejectedValueOnce(new Error("failed"));

    await expect(doubles.github.context(yoloJob())).rejects.toThrow("failed");
    await expect(doubles.github.context(yoloJob())).resolves.toMatchObject({
      secrets: ["secret"],
    });
  });
});

describe("RunnerManagedGitHub context preconditions", () => {
  it("requires a plan binding and a run", async () => {
    const doubles = setup();

    await expect(
      doubles.github.context(yoloJob({ plan: undefined })),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
    doubles.find.mockResolvedValue(null);
    await expect(doubles.github.context(yoloJob())).rejects.toMatchObject({
      code: "plan_run_unavailable",
    });
  });

  it("refuses a workspace other than the frozen one", async () => {
    const doubles = setup();

    await expect(
      doubles.github.context(
        yoloJob({
          execution: {
            workspace: "/other",
            program: {
              kind: "cli",
              access: "yolo",
              route: { connectionId: LOCAL_RUNNER_CONNECTION_ID },
            },
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });

  it("offers no project access without a workspace", async () => {
    const doubles = setup();
    vi.mocked(planStepDirectory).mockReturnValue(null);

    await doubles.github.context(yoloJob());

    expect(doubles.resolve).not.toHaveBeenCalled();
    expect(doubles.resolveBridge).not.toHaveBeenCalled();
    expect(doubles.prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        access: {
          status: "unavailable",
          reason: "no authorized project connection",
        },
        bridge: null,
        gh: null,
      }),
    );
  });

  it("offers no project access for an unknown step", async () => {
    const doubles = setup();
    vi.mocked(readPlanSnapshot).mockReturnValue({
      steps: [],
    } as unknown as ReturnType<typeof readPlanSnapshot>);

    await doubles.github.context(yoloJob());

    expect(planStepDirectory).not.toHaveBeenCalled();
    expect(doubles.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ bridge: null }),
    );
  });

  it("offers no operator bridge to grouped steps", async () => {
    const doubles = setup();
    stepSnapshot("group");

    await doubles.github.context(yoloJob());

    expect(doubles.resolveBridge).not.toHaveBeenCalled();
    expect(doubles.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ bridge: null }),
    );
  });
});

describe("RunnerManagedGitHub close", () => {
  it("keeps helpers until the closeout is confirmed", async () => {
    const doubles = setup();

    await doubles.github.close(yoloJob());
    await doubles.github.close(
      yoloJob({ outcome: { closeout: "pending" }, cancellation: {} }),
    );

    expect(doubles.cleanupRunner).not.toHaveBeenCalled();
  });

  it("cleans up prepared helpers of a confirmed job", async () => {
    const doubles = setup();
    await doubles.github.context(yoloJob());

    await doubles.github.close(yoloJob({ outcome: { closeout: "confirmed" } }));
    await doubles.github.context(yoloJob());

    expect(doubles.cleanup).toHaveBeenCalledTimes(1);
    expect(doubles.cleanupRunner).toHaveBeenCalledWith("job-1");
    expect(doubles.prepare).toHaveBeenCalledTimes(2);
  });

  it("cleans up credentials of a confirmed cancellation", async () => {
    const doubles = setup();

    await doubles.github.close(
      yoloJob({ cancellation: { closeout: "confirmed" } }),
    );

    expect(doubles.cleanup).not.toHaveBeenCalled();
    expect(doubles.cleanupRunner).toHaveBeenCalledWith("job-1");
  });
});
