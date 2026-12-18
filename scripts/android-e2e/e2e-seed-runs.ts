import { randomUUID } from "node:crypto";

import {
  PICA_MOBILE_NOTIFICATION_PLATFORM,
  PICA_MOBILE_NOTIFICATION_PROVIDER,
} from "../../definition/PicaMobileNotifications";

import { MobileClient } from "./e2e-mobile-client";
import { E2E_ACCOUNTS, E2E_PLANS } from "./seed/e2e-fixtures";

import type { E2eEndpoints } from "./e2e-instance-config";
import type { ProbeStep } from "./e2e-report";
import type { E2eCredential } from "./e2e-run-directory";
import type { E2eAccountKey } from "./seed/e2e-fixtures";

const RUN_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 1_000;
const PLAN_REVISION = 1;
const FINAL_STATUSES: readonly string[] = ["completed", "failed", "cancelled"];

/** Who starts which plan, and how its run has to end. */
const STARTS: readonly {
  readonly key: E2eAccountKey;
  readonly planId: string;
  readonly planName: string;
  readonly endsAs: "completed" | "failed";
}[] = [
  {
    key: "admin",
    planId: E2E_PLANS.adminOnly.id,
    planName: E2E_PLANS.adminOnly.name,
    endsAs: "completed",
  },
  {
    key: "user",
    planId: E2E_PLANS.shared.id,
    planName: E2E_PLANS.shared.name,
    endsAs: "completed",
  },
  {
    key: "admin",
    planId: E2E_PLANS.agentStep.id,
    planName: E2E_PLANS.agentStep.name,
    endsAs: "failed",
  },
];

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

async function runStatus(
  client: MobileClient,
  planId: string,
  runId: string,
): Promise<string | null> {
  const answer = await client.request("plans_sync", { since: null });
  const rows = field(answer.payload, "plans");
  if (!Array.isArray(rows)) return null;
  const row = rows.find(
    (entry: unknown) =>
      field(entry, "id") === planId && field(entry, "runId") === runId,
  );
  const status = field(row, "status");
  return typeof status === "string" ? status : null;
}

async function waitForRun(
  client: MobileClient,
  planId: string,
  runId: string,
): Promise<string> {
  const deadline = Date.now() + RUN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const status = await runStatus(client, planId, runId);
    if (status !== null && FINAL_STATUSES.includes(status)) return status;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error("The run did not end in time.");
}

async function startRun(
  endpoints: E2eEndpoints,
  credential: E2eCredential,
  start: (typeof STARTS)[number],
): Promise<string> {
  const client = await MobileClient.open(endpoints.mobileSocket);
  try {
    await client.signIn(credential.username, credential.password);
    // A registered device makes the run's events reach the push simulation.
    await client.request("notification_register", {
      deviceId: `e2e-device-${start.key}-0000000001`,
      platform: PICA_MOBILE_NOTIFICATION_PLATFORM,
      provider: PICA_MOBILE_NOTIFICATION_PROVIDER,
      token: `synthetic-fcm-token-${start.key}`,
      locale: "de",
      preview: "details",
    });
    const started = await client.request("plan_start", {
      planId: start.planId,
      operationId: randomUUID(),
      expectedRevision: PLAN_REVISION,
    });
    const runId = field(started.payload, "runId");
    if (started.type !== "plan_started" || typeof runId !== "string")
      throw new Error(`plan_start answered "${started.type}".`);
    const status = await waitForRun(client, start.planId, runId);
    if (status !== start.endsAs)
      throw new Error(
        `The run of "${start.planName}" ended as "${status}", not as "${start.endsAs}".`,
      );
    return `"${start.planName}" ended as ${status}, as intended`;
  } finally {
    client.close();
  }
}

/**
 * Starts the seed runs and waits until each one has ended as intended.
 * @param endpoints - The addresses of the instance.
 * @param credentials - The test accounts with their passwords.
 * @returns One step per started run.
 * @remarks
 * Two plans without an agent step finish on their own; the plan with an agent
 * step ends as failed, because the simulation refuses its session. No run
 * needs a provider. The runs leave a run history, dashboard entries and the
 * events of synthetic notifications for a successful and for a failed run.
 * Each account first registers a synthetic device, so the push simulation
 * prints what it would hand over to FCM.
 */
export async function startSeedRuns(
  endpoints: E2eEndpoints,
  credentials: readonly E2eCredential[],
): Promise<readonly ProbeStep[]> {
  const steps: ProbeStep[] = [];
  for (const start of STARTS) {
    const name = `${E2E_ACCOUNTS[start.key].username}:seed-run-${start.endsAs}`;
    const credential = credentials.find(
      (entry) => entry.username === E2E_ACCOUNTS[start.key].username,
    );
    if (credential === undefined) {
      steps.push({ name, isOk: false, detail: "No password stored." });
      continue;
    }
    try {
      steps.push({
        name,
        isOk: true,
        detail: await startRun(endpoints, credential, start),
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
