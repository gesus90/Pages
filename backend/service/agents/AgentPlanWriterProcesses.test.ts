import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  hasEndedOwnedNamespace,
  previousBootNamespaceState,
} from "@/backend/agents/cli/CliOwnedNamespace";
import {
  hasInactiveRecordedUnit,
  hasRunningWorkerUnit,
} from "@/backend/agents/cli/CliWorkerUnit";

import { hasNoSessionProcesses } from "./AgentPlanRecovery";
import {
  checkPlanWriters,
  findLiveLocalWriter,
  hasEndedWriter,
  hasNoLeaseWriter,
  hasNoPlanWriters,
} from "./AgentPlanWriterProcesses";
import { startedBeforeBoot } from "./resources/AcpLeaseEvidence";

import type { AcpResourceRecord } from "@/definition/AcpResource";
import type { AgentPlanRun } from "@/definition/AgentPlan";

vi.mock("@/backend/agents/cli/CliOwnedNamespace", () => ({
  hasEndedOwnedNamespace: vi.fn(),
  previousBootNamespaceState: vi.fn(),
}));
vi.mock("@/backend/agents/cli/CliWorkerUnit", () => ({
  hasInactiveRecordedUnit: vi.fn(),
  hasRunningWorkerUnit: vi.fn(),
}));
vi.mock("./AgentPlanRecovery", () => ({ hasNoSessionProcesses: vi.fn() }));
vi.mock("./resources/AcpLeaseEvidence", () => ({ startedBeforeBoot: vi.fn() }));

const namespace = { id: "ns" } as unknown as never;

function lease(parts: object = {}): AcpResourceRecord {
  return {
    state: "cleanup_failed",
    instanceId: "inst",
    lifecycle: "spawned",
    since: "t",
    ...parts,
  } as unknown as AcpResourceRecord;
}

beforeEach(() => {
  vi.mocked(previousBootNamespaceState)
    .mockReset()
    .mockResolvedValue("gone" as never);
  vi.mocked(hasEndedOwnedNamespace).mockReset().mockResolvedValue(true);
  vi.mocked(hasInactiveRecordedUnit).mockReset().mockResolvedValue(true);
  vi.mocked(hasRunningWorkerUnit).mockReset().mockResolvedValue(false);
  vi.mocked(startedBeforeBoot).mockReset().mockResolvedValue(true);
  vi.mocked(hasNoSessionProcesses).mockReset().mockResolvedValue(true);
});

describe("hasEndedWriter", () => {
  it("refuses a live namespace from the previous boot", async () => {
    vi.mocked(previousBootNamespaceState).mockResolvedValue("alive");
    expect(await hasEndedWriter(namespace)).toBe(false);
  });

  it("refuses a namespace that has not ended", async () => {
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValue(false);
    expect(await hasEndedWriter(namespace)).toBe(false);
  });

  it("accepts an ended namespace without a unit or with an inactive one", async () => {
    expect(await hasEndedWriter(namespace)).toBe(true);
    expect(await hasEndedWriter({ unit: "u" } as unknown as never)).toBe(true);
    vi.mocked(hasInactiveRecordedUnit).mockResolvedValue(false);
    expect(await hasEndedWriter({ unit: "u" } as unknown as never)).toBe(false);
  });
});

describe("hasNoLeaseWriter", () => {
  it("only judges a lease whose cleanup failed", async () => {
    expect(await hasNoLeaseWriter(lease({ state: "active" }))).toBe(false);
  });

  it("refuses writers that have not ended", async () => {
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValueOnce(false);
    expect(await hasNoLeaseWriter(lease({ namespace }))).toBe(false);
    vi.mocked(hasInactiveRecordedUnit).mockResolvedValueOnce(false);
    expect(await hasNoLeaseWriter(lease({ workerUnit: "u" }))).toBe(false);
    vi.mocked(hasRunningWorkerUnit).mockResolvedValueOnce(true);
    expect(await hasNoLeaseWriter(lease())).toBe(false);
  });

  it("proves the end by namespace, lifecycle or boot time", async () => {
    expect(await hasNoLeaseWriter(lease({ namespace }))).toBe(true);
    expect(await hasNoLeaseWriter(lease({ lifecycle: "not_spawned" }))).toBe(
      true,
    );
    expect(await hasNoLeaseWriter(lease())).toBe(true);
    vi.mocked(startedBeforeBoot).mockResolvedValue(false);
    expect(await hasNoLeaseWriter(lease())).toBe(false);
  });
});

describe("hasNoPlanWriters", () => {
  const owned = (id: string, parts: object = {}): object => ({
    id,
    status: "succeeded",
    session: { instanceId: id, namespace, ...parts },
  });

  it("confirms the sessions and scripts whose writers ended", async () => {
    const run = {
      steps: [
        owned("a"),
        owned("b", { effective: { execution: "native" } }),
        {
          id: "c",
          status: "succeeded",
          script: { instanceId: "c", namespace },
        },
        { id: "plain", status: "succeeded" },
        {
          id: "unit",
          status: "succeeded",
          session: { instanceId: "unit", namespace },
        },
      ],
      loops: [
        {
          sessions: [{ instanceId: "a" }, { instanceId: "c" }],
          iterations: [{ nodes: [owned("a")] }],
        },
        { sessions: [{}], iterations: [] },
      ],
    } as unknown as AgentPlanRun;
    expect(await hasNoPlanWriters(run, new Set(["x"]))).toBe(true);
    const checked = vi.mocked(hasNoSessionProcesses).mock.calls[0]?.[0];
    expect(checked.steps[0]?.session).toMatchObject({
      closeout: "confirmed",
      containment: "pid_namespace",
    });
    expect(checked.steps[1]?.session).not.toHaveProperty("containment");
    expect(checked.steps[2]?.script).toMatchObject({ closeout: "confirmed" });
    expect(checked.loops?.[0]).toMatchObject({ cleanup: "confirmed" });
    expect(checked.loops?.[1]).not.toHaveProperty("cleanup");
  });

  it("works for a run without loops and defers to the process check", async () => {
    vi.mocked(hasNoSessionProcesses).mockResolvedValue(false);
    expect(await hasNoPlanWriters({ steps: [] } as unknown as never)).toBe(
      false,
    );
  });

  it("refuses an unconfirmed remote closeout and a live writer", async () => {
    const remote = {
      id: "r",
      status: "running",
      remote: { closeout: "pending" },
    };
    expect(
      await hasNoPlanWriters({ steps: [remote] } as unknown as never),
    ).toBe(false);
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValueOnce(false);
    expect(
      await hasNoPlanWriters({ steps: [owned("a")] } as unknown as never),
    ).toBe(false);
    vi.mocked(hasRunningWorkerUnit).mockResolvedValueOnce(true);
    expect(
      await hasNoPlanWriters({ steps: [owned("a")] } as unknown as never),
    ).toBe(false);
  });

  it("accepts remote targets and owners without an instance", async () => {
    const remoteTarget = {
      id: "r",
      status: "succeeded",
      execution: { target: { kind: "remote" } },
      remote: { closeout: "confirmed" },
    };
    const anonymous = {
      id: "n",
      status: "succeeded",
      session: { namespace },
    };
    expect(
      await hasNoPlanWriters({
        steps: [remoteTarget, anonymous],
      } as unknown as never),
    ).toBe(true);
  });
});

describe("checkPlanWriters closeout blockers", () => {
  it("confirms loops whose sessions were proven ended and names a resource", async () => {
    vi.mocked(hasNoSessionProcesses).mockResolvedValue(false);
    const loop = {
      id: "loop",
      cleanup: "pending",
      sessions: [{ instanceId: "a", state: "open", closeout: "pending" }],
      iterations: [{ nodes: [] }],
    };
    const run = { steps: [], loops: [loop] } as unknown as AgentPlanRun;
    expect(await checkPlanWriters(run)).toEqual({
      hasEnded: false,
      blocker: {
        stepId: "loop",
        kind: "loop",
        reason: "closeout_unconfirmed",
      },
    });
    expect(await checkPlanWriters(run, new Set(["a"]))).toEqual({
      hasEnded: false,
    });
  });
});

describe("checkPlanWriters runner claims", () => {
  it("names the first claim without a confirmed closeout", async () => {
    vi.mocked(hasNoSessionProcesses).mockResolvedValue(false);
    const run = {
      steps: [],
      runnerJobs: [
        { stepId: "done", closeout: "confirmed" },
        { stepId: "open", closeout: "pending" },
      ],
    } as unknown as AgentPlanRun;
    expect(await checkPlanWriters(run)).toEqual({
      hasEnded: false,
      blocker: {
        stepId: "open",
        kind: "remote_attempt",
        reason: "closeout_unconfirmed",
      },
    });
  });
});

describe("findLiveLocalWriter", () => {
  const step = (id: string): object => ({
    id,
    status: "failed",
    script: { instanceId: id, namespace, closeout: "failed" },
  });

  it("finds none when every local writer ended", async () => {
    const remote = {
      id: "remote",
      status: "failed",
      execution: { target: { kind: "remote" } },
      remote: { closeout: "confirmed" },
    };
    const unconfirmed = {
      id: "claimed",
      status: "failed",
      session: { runnerOwned: true, closeout: "failed", namespace },
    };
    const run = {
      steps: [remote, unconfirmed, step("a")],
    } as unknown as AgentPlanRun;
    expect(await findLiveLocalWriter(run)).toBeNull();
    expect(previousBootNamespaceState).toHaveBeenCalledTimes(1);
  });

  it("names the first local step whose processes remain", async () => {
    vi.mocked(hasEndedOwnedNamespace).mockResolvedValue(false);
    const run = { steps: [step("a"), step("b")] } as unknown as AgentPlanRun;
    expect(await findLiveLocalWriter(run)).toEqual({
      stepId: "a",
      kind: "local_script",
      reason: "processes_remaining",
    });
  });
});
