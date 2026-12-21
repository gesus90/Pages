import { z } from "zod";

import { PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH } from "./PicaMobileProtocol";

import type { PicaMobilePlanRunAction } from "./PicaMobileProtocol";

/** The actions of `plan_run_control` on the run itself; starting a plan is deliberately none of them. */
const PICA_MOBILE_PLAN_RUN_ACTIONS = [
  "pause",
  "resume",
  "stop",
] as const satisfies readonly PicaMobilePlanRunAction[];

const planText = z.string().min(1).max(PICA_MOBILE_MAXIMUM_PLAN_TEXT_LENGTH);

const runFields = {
  planId: planText,
  runId: planText,
  expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
};

const picaMobilePlanRunActionPayloadSchema = z.strictObject({
  ...runFields,
  action: z.enum(PICA_MOBILE_PLAN_RUN_ACTIONS),
});

const picaMobilePlanRunReleasePayloadSchema = z.strictObject({
  ...runFields,
  action: z.literal("release"),
  operationId: planText,
  target: z.strictObject({ planId: planText, runId: planText }),
});

/**
 * A `plan_run_control` message (`plans.control.v1`): one action on one own run.
 * @remarks
 * `runId` names the run of the plan row or of `plan_get`, and
 * `expectedRevision` the revision of that run the client last saw (`revision`
 * of `run.flow`, of `plan_run_controlled` or `currentRevision` of a
 * `conflict`). Unknown fields are refused, so no other action, such as a
 * start, slips through. `release` (`plans.control.release.v1`) frees the
 * reservation of another, ended run: `target` names its plan and run exactly
 * as `run.flow.release` offered them, and `operationId` stays the same for
 * every repetition of the same decision.
 */
export const picaMobilePlanRunControlPayloadSchema = z.union([
  picaMobilePlanRunActionPayloadSchema,
  picaMobilePlanRunReleasePayloadSchema,
]);

/** The checked payload of `plan_run_control`. */
export type PicaMobilePlanRunControlPayload = z.infer<
  typeof picaMobilePlanRunControlPayloadSchema
>;

/** The checked payload of `plan_run_control` that pauses, resumes or stops the run. */
export type PicaMobilePlanRunActionPayload = z.infer<
  typeof picaMobilePlanRunActionPayloadSchema
>;

/** The checked payload of `plan_run_control` that releases a reservation. */
export type PicaMobilePlanRunReleasePayload = z.infer<
  typeof picaMobilePlanRunReleasePayloadSchema
>;
