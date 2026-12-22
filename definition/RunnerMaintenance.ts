import { z } from "zod";

/** The shipped release. */
export const RUNNER_RELEASE = "1.25.7";
export const RUNNER_PREVIOUS_RELEASE = "1.24.0";
/** Patch release also supported while runners update to the current release. */
export const RUNNER_PREVIOUS_PATCH_RELEASE = "1.24.1";
/** Releases admitted for new runner work during the update window. */
export const SUPPORTED_RUNNER_RELEASES: readonly string[] = [
  RUNNER_RELEASE,
  "1.25.6",
  "1.25.5",
  "1.25.4",
  "1.25.3",
  "1.25.2",
  "1.25.1",
  "1.25.0",
  RUNNER_PREVIOUS_RELEASE,
  RUNNER_PREVIOUS_PATCH_RELEASE,
];

/** Persisted administrator choices; a missing address inherits the public Pages address. */
export const runnerSettingsSchema = z
  .object({
    address: z.string().max(2048).nullable(),
    allowInsecureLan: z.boolean(),
    automaticUpdates: z.boolean(),
  })
  .strict();
export type RunnerSettings = z.infer<typeof runnerSettingsSchema>;

/** Bounded receipts carried only after authenticated reconciliation. */
export const runnerMaintenanceSchema = z
  .object({
    version: z.literal(1),
    type: z.literal("maintenance"),
    sessionId: z.string().uuid(),
    runnerVersion: z.string().max(40),
    updateVersion: z.literal(1),
    historyAcknowledgementVersion: z.literal(1).optional(),
    status: z.enum([
      "idle",
      "deferred",
      "restarting",
      "failed",
      "verified",
      "rolled-back",
    ]),
    reason: z
      .enum([
        "active_jobs",
        "pending_receipt",
        "package_invalid",
        "exchange_failed",
        "restart_failed",
        "restart_unavailable",
      ])
      .optional(),
    targetVersion: z.string().max(40).optional(),
    blockers: z
      .object({
        openJobs: z.number().int().min(0).max(1000),
        pendingHistoryEvents: z.number().int().nonnegative().safe(),
        deferredHistoryEvents: z.number().int().nonnegative().safe(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type RunnerMaintenanceReceipt = z.infer<typeof runnerMaintenanceSchema>;

/** A package contains code only, never credentials, job journals or administrator configuration. */
export interface RunnerUpdatePackage {
  readonly version: string;
  readonly sha256: string;
  readonly payload: string;
}

/** Durable operator intent and the last update receipt of the authenticated session. */
export interface RunnerMaintenanceState {
  readonly requested: boolean;
  readonly receipt: RunnerMaintenanceReceipt | null;
}

/** A bounded receipt for the settled part of a runner's deferred-history journal. */
export interface RunnerHistoryAcknowledgement {
  readonly through: number;
  readonly pendingSequences: readonly number[];
}

/** Server-to-runner maintenance response on the existing authenticated channel. */
export interface RunnerMaintenanceReply {
  readonly version: 1;
  readonly type: "maintenance";
  readonly sessionId: string;
  readonly endpoint: string | null;
  readonly allowInsecureLan: boolean;
  readonly historyAcknowledgement?: RunnerHistoryAcknowledgement;
  readonly update?: RunnerUpdatePackage;
}
