import { describe, expect, it } from "vitest";

import { planSessionActivity } from "./PlanSessionActivity";

import type { AgentPlanRun } from "@/definition/AgentPlan";
import type { PlanBridgeGrant } from "./PlanBridgeGrants";

const grant: PlanBridgeGrant = {
  runId: "run",
  stepId: "node",
  instanceId: "instance",
  token: "token",
  expiresAt: 0,
};

interface ResultFields {
  readonly id: string;
  readonly status: string;
  readonly session?: { readonly instanceId: string };
  readonly swarm?: Record<string, never>;
}

interface RunFields {
  readonly status: string;
  readonly stopRequested: boolean;
  readonly steps: readonly ResultFields[];
  readonly runnerJobs?: readonly { stepId: string; closeout: string }[];
}

function result(overrides: Partial<ResultFields> = {}): ResultFields {
  return { id: "node", status: "running", ...overrides };
}

function run(overrides: Partial<RunFields> = {}): AgentPlanRun {
  const fields: RunFields = {
    status: "running",
    stopRequested: false,
    steps: [],
    ...overrides,
  };
  const stored: unknown = { id: "run", ...fields };
  return stored as AgentPlanRun;
}

async function active(
  stored: AgentPlanRun | null,
  forGrant = grant,
): Promise<boolean> {
  const check = planSessionActivity({ find: async () => stored });
  return check(forGrant);
}

describe("planSessionActivity", () => {
  it("refuses an unknown or stopping run", async () => {
    expect(await active(null)).toBe(false);
    expect(await active(run({ stopRequested: true }))).toBe(false);
  });

  it("refuses a run that neither runs, pauses nor drains", async () => {
    expect(await active(run({ status: "failed" }))).toBe(false);
    expect(
      await active(
        run({
          status: "failed",
          runnerJobs: [{ stepId: "node", closeout: "done" }],
        }),
      ),
    ).toBe(false);
  });

  it("admits a running step of the session instance", async () => {
    const steps = [result({ session: { instanceId: "instance" } })];
    expect(await active(run({ steps }))).toBe(true);
    expect(await active(run({ status: "pausing", steps }))).toBe(true);
  });

  it("refuses a step of another instance or one that is not running", async () => {
    expect(
      await active(
        run({
          steps: [result({ session: { instanceId: "other" } })],
        }),
      ),
    ).toBe(false);
    expect(
      await active(
        run({
          steps: [
            result({ status: "done", session: { instanceId: "instance" } }),
          ],
        }),
      ),
    ).toBe(false);
  });

  it("admits a draining step whose closeout is pending", async () => {
    const stored = run({
      status: "failed",
      steps: [
        result({ status: "failed", session: { instanceId: "instance" } }),
      ],
      runnerJobs: [{ stepId: "node", closeout: "pending" }],
    });
    expect(await active(stored)).toBe(true);
  });

  it("admits a swarm helper of a running swarm node", async () => {
    const stored = run({
      steps: [result({ swarm: {} })],
    });
    expect(await active(stored, { ...grant, stepId: "node::H1" })).toBe(true);
    expect(await active(stored, { ...grant, stepId: "foreign::H1" })).toBe(
      false,
    );
  });

  it("does not take a plain step for a swarm session", async () => {
    const stored = run({ steps: [result({})] });
    expect(await active(stored)).toBe(false);
  });
});
