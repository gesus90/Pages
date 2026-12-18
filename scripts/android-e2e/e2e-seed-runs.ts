import { randomUUID } from "node:crypto";

import {
  PICA_MOBILE_NOTIFICATION_PLATFORM,
  PICA_MOBILE_NOTIFICATION_PROVIDER,
} from "../../definition/PicaMobileNotifications";

import { MobileClient } from "./e2e-mobile-client";
import {
  isActiveRunStatus,
  markPlanRunFailed,
  stopPlanRun,
  waitForRunState,
} from "./e2e-plan-runs";
import { E2E_ACCOUNTS, E2E_PLANS } from "./seed/e2e-fixtures";

import type { Database } from "../../backend/database/Database";
import type { E2eEndpoints } from "./e2e-instance-config";
import type { ProbeStep } from "./e2e-report";
import type { E2eCredential } from "./e2e-run-directory";
import type { E2eAccountKey, E2ePlanKey } from "./seed/e2e-fixtures";

const PLAN_REVISION = 1;

/**
 * How a seed run has to end: `failed` by the simulation, `waiting` for the
 * workspace while it keeps running, or `marked-failed`, which is stopped
 * while it waits and then stored as failed.
 */
type SeedOutcome = "failed" | "waiting" | "marked-failed";

/** Who starts which plan, how its run has to end and for which suites. */
interface SeedStart {
  readonly account: E2eAccountKey;
  readonly plan: E2ePlanKey;
  readonly outcome: SeedOutcome;
  /** The suites that need the run; `null` for every suite. */
  readonly suites: readonly string[] | null;
}

/**
 * The runs in their order: the first holds the workspace, so every later
 * writing run waits for it and keeps running.
 * @remarks
 * The dataset counts exactly one running own run of E2E Anna on the
 * dashboard, so the run of E2E Plan Steuerung is only started for the
 * suite that pauses, resumes and stops it, or when every suite is seeded.
 */
const STARTS: readonly SeedStart[] = [
  { account: "admin", plan: "holder", outcome: "failed", suites: null },
  { account: "userA", plan: "blocked", outcome: "failed", suites: null },
  { account: "userA", plan: "failed", outcome: "marked-failed", suites: null },
  { account: "userA", plan: "running", outcome: "waiting", suites: null },
  { account: "userB", plan: "team", outcome: "waiting", suites: null },
  { account: "userA", plan: "control", outcome: "waiting", suites: ["plans"] },
];

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

function isWaitingForWorkspace(view: Record<string, unknown>): boolean {
  return view.isWaitingForWorkspace === true;
}

async function startPlan(
  endpoints: E2eEndpoints,
  credential: E2eCredential,
  start: SeedStart,
): Promise<string> {
  const client = await MobileClient.open(endpoints.mobileSocket);
  try {
    await client.signIn(credential.username, credential.password);
    // A registered device makes the run's events reach the push simulation.
    await client.request("notification_register", {
      deviceId: `e2e-device-${start.account}-0000000001`,
      platform: PICA_MOBILE_NOTIFICATION_PLATFORM,
      provider: PICA_MOBILE_NOTIFICATION_PROVIDER,
      token: `synthetic-fcm-token-${start.account}`,
      locale: "de",
      preview: "details",
    });
    const started = await client.request("plan_start", {
      planId: E2E_PLANS[start.plan].id,
      operationId: randomUUID(),
      expectedRevision: PLAN_REVISION,
    });
    const runId = field(started.payload, "runId");
    if (started.type !== "plan_started" || typeof runId !== "string")
      throw new Error(`plan_start answered "${started.type}".`);
    return runId;
  } finally {
    client.close();
  }
}

async function settle(
  database: Pick<Database, "query" | "execute">,
  runId: string,
  outcome: SeedOutcome,
): Promise<string> {
  if (outcome === "failed") {
    const status = await waitForRunState(
      database,
      runId,
      (state) => !isActiveRunStatus(state.status),
    );
    if (status !== "failed")
      throw new Error(`The run ended as "${status}", not as "failed".`);
    return "ended as failed, as intended";
  }
  await waitForRunState(
    database,
    runId,
    (state) => state.status === "running" && isWaitingForWorkspace(state.view),
  );
  if (outcome === "waiting")
    return "runs and waits for the workspace, as intended";
  await stopPlanRun(database, runId);
  await markPlanRunFailed(database, runId);
  return "stopped while waiting and stored as failed, as intended";
}

/** What the seed runs need from the run. */
export interface SeedRunInput {
  readonly endpoints: E2eEndpoints;
  readonly credentials: readonly E2eCredential[];
  readonly database: Pick<Database, "query" | "execute">;
  /** The suite the instance is seeded for; `null` for every suite. */
  readonly suite: string | null;
}

/**
 * Starts the seed runs in order and waits until each one has its state.
 * @param input - The instance, its accounts, its database and the suite.
 * @returns One step per started run.
 * @remarks
 * The administrator's plan fails at its writing step, which the simulation
 * refuses, and keeps the write reservation of the workspace, because a failed
 * run stays continuable. Every later run with a writing step therefore waits
 * for the workspace and keeps running without any provider. The reading step
 * of E2E Plan Blockiert is refused at once, which Pages shows as blocked. The
 * run of E2E Plan Fehler is stopped while it waits and stored as failed.
 * Each account first registers a synthetic device, so the push simulation
 * prints what it would hand over to FCM.
 */
export async function startSeedRuns(
  input: SeedRunInput,
): Promise<readonly ProbeStep[]> {
  const steps: ProbeStep[] = [];
  const starts = STARTS.filter(
    (start) =>
      start.suites === null ||
      input.suite === null ||
      start.suites.includes(input.suite),
  );
  for (const start of starts) {
    const { username } = E2E_ACCOUNTS[start.account];
    const name = `${username}:seed-run-${start.plan}`;
    const credential = input.credentials.find(
      (entry) => entry.username === username,
    );
    try {
      if (credential === undefined) throw new Error("No password stored.");
      const runId = await startPlan(input.endpoints, credential, start);
      const detail = await settle(input.database, runId, start.outcome);
      steps.push({
        name,
        isOk: true,
        detail: `"${E2E_PLANS[start.plan].name}" ${detail}`,
      });
    } catch (error: unknown) {
      steps.push({
        name,
        isOk: false,
        detail: error instanceof Error ? error.message : "The run failed.",
      });
    }
  }
  return steps;
}
