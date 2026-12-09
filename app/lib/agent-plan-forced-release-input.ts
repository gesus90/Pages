import { z } from "zod";

import { FORCED_RELEASE_REFUSAL_CODES } from "@/definition/AgentPlanForcedRelease";

import type {
  ForcedReleasePreview,
  ForcedReleaseRefusal,
} from "@/definition/AgentPlanForcedRelease";

const refusalSchema = z.object({
  code: z.enum(FORCED_RELEASE_REFUSAL_CODES),
  stepId: z.string().optional(),
  attemptId: z.string().optional(),
  jobId: z.string().optional(),
  detail: z.string().optional(),
});

const hostStateSchema = z.enum(["ended", "alive", "not_checked"]);

const previewSchema = z.object({
  planId: z.string().min(1),
  planName: z.string(),
  workspaceId: z.string(),
  runId: z.string().min(1),
  status: z.enum([
    "running",
    "pausing",
    "paused",
    "stopping",
    "succeeded",
    "failed",
    "cancelled",
    "work_done_closeout_open",
  ]),
  acquiredAt: z.iso.datetime(),
  ageMilliseconds: z.number().int().nonnegative(),
  resources: z.array(z.string()),
  storedCloseouts: z.array(
    z.object({
      kind: z.enum(["runner_job", "remote_attempt", "loop"]),
      stepId: z.string(),
      attemptId: z.string().nullable(),
      jobId: z.string().nullable(),
      closeout: z.enum(["confirmed", "failed", "unknown"]),
    }),
  ),
  runnerFacts: z.array(
    z.object({
      stepId: z.string(),
      attemptId: z.string(),
      jobId: z.string().nullable(),
      isReachable: z.boolean(),
      jobStatus: z
        .enum([
          "queued",
          "accepted",
          "running",
          "completed",
          "failed",
          "interrupted",
          "lost",
        ])
        .nullable(),
      runnerCloseout: z
        .enum(["confirmed", "failed", "pending", "none"])
        .nullable(),
      isStatusClear: z.boolean(),
      process: hostStateSchema,
      scope: hostStateSchema,
    }),
  ),
  regularRefusal: refusalSchema.nullable(),
  blockers: z.array(refusalSchema),
  requiresUnverifiedConfirmation: z.boolean(),
  canForceRelease: z.boolean(),
  previewDigest: z.string().regex(/^[a-f0-9]{64}$/u),
});

/** The answer of the plan runs route to the preview or the confirmed step of a forced release. */
export type ForcedReleaseReply =
  | { readonly ok: true; readonly preview: ForcedReleasePreview | null }
  | {
      readonly ok: false;
      readonly code: string;
      readonly refusal: ForcedReleaseRefusal | null;
    };

/**
 * Reads the answer of the server and rejects a malformed one.
 * @param payload - The parsed JSON body of the response.
 * @returns The preview of a successful answer, or the refusal of a failed one.
 */
export function readForcedReleaseReply(payload: unknown): ForcedReleaseReply {
  const reply = z
    .union([
      z.object({ ok: z.literal(true), preview: previewSchema.nullable() }),
      z.object({
        ok: z.literal(false),
        error: z.string(),
        refusal: refusalSchema.optional(),
      }),
    ])
    .parse(payload);
  if (reply.ok) return { ok: true, preview: reply.preview };
  return { ok: false, code: reply.error, refusal: reply.refusal ?? null };
}
