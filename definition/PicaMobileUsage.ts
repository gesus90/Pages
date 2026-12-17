import { z } from "zod";

import { ANTIGRAVITY_QUOTA_GROUP_LIMIT } from "./AntigravityQuota";
import { quotaStatusSchema } from "./ClaudeQuota";
import { executionLocationSchema } from "./ExecutionLocation";
import { openRouterQuotaAccountSchema } from "./OpenRouterQuota";
import { ZAI_QUOTA_MEASURES, ZAI_WINDOW_UNITS } from "./ZaiCodingPlanQuota";

/** Most accounts a `usage` snapshot contains. */
export const PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS = 500;

/** Longest `usage` frame Pages sends, in UTF-16 code units. */
export const PICA_MOBILE_MAXIMUM_USAGE_FRAME_LENGTH = 262_144;

const connectionIdSchema = z.string().min(1).max(200);
const isoTimeSchema = z.iso.datetime({ offset: true });
const statusSchema = quotaStatusSchema.refine((status) => {
  if ("at" in status)
    return isoTimeSchema.nullable().safeParse(status.at).success;
  if ("lastSuccessAt" in status)
    return isoTimeSchema.nullable().safeParse(status.lastSuccessAt).success;
  return true;
});

/** Validates the requests of `usage.v1`, including their exact payload fields. */
export const picaMobileUsageRequestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("usage_get"), payload: z.strictObject({}) }),
  z.object({
    type: z.literal("usage_refresh"),
    payload: z.strictObject({ connectionId: connectionIdSchema }),
  }),
]);

/** One request of `usage.v1`. */
export type PicaMobileUsageRequest = z.infer<
  typeof picaMobileUsageRequestSchema
>;

const percentageSchema = z.number().int().min(0).max(100);
const forecastSchema = z.union([
  z.object({
    kind: z.literal("enough"),
    restAtResetPercent: z.number().min(0).max(100),
  }),
  z.object({
    kind: z.literal("depleting"),
    timeToEmptyMs: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.enum([
      "steady",
      "collecting",
      "newWindow",
      "unavailable",
      "hidden",
    ]),
  }),
]);

const countSchema = z.number().nonnegative().nullable();
const windowSchema = z.object({
  key: z.string().min(1).max(80),
  kind: z.enum([
    "five_hour",
    "seven_day",
    "primary",
    "secondary",
    ...ZAI_QUOTA_MEASURES,
  ]),
  durationMinutes: z.number().int().positive().nullable(),
  resetsAt: isoTimeSchema.nullable(),
  remainingPercent: percentageSchema.nullable(),
  target: percentageSchema.nullable(),
  forecast: forecastSchema,
  used: countSchema.optional(),
  limit: countSchema.optional(),
  remaining: countSchema.optional(),
  measure: z.enum(ZAI_QUOTA_MEASURES).optional(),
  length: z
    .object({
      unit: z.enum(ZAI_WINDOW_UNITS),
      count: z.number().int().positive(),
    })
    .nullable()
    .optional(),
});

/** One window with its presentation at the time of the response. */
export type PicaMobileUsageWindow = z.infer<typeof windowSchema>;

const openRouterKeySchema = openRouterQuotaAccountSchema.shape.key;
const [accountCreditsSchema, manualCreditsSchema] =
  openRouterQuotaAccountSchema.shape.credits.unwrap().options;
const openRouterSchema = z.object({
  key: openRouterKeySchema.omit({ executionLocation: true }).extend({
    reading: openRouterKeySchema.shape.reading
      .unwrap()
      .extend({ limit: countSchema })
      .nullable(),
  }),
  credits: z
    .discriminatedUnion("mode", [
      accountCreditsSchema.omit({ executionLocation: true }),
      manualCreditsSchema.omit({ executionLocation: true, startAmount: true }),
    ])
    .optional(),
});

const accountSchema = z.object({
  connectionId: connectionIdSchema,
  provider: z.string().min(1),
  name: z.string().max(400),
  plan: z.string().nullable(),
  executionLocation: executionLocationSchema.optional(),
  status: statusSchema.optional(),
  limit: z
    .object({
      resetsAt: isoTimeSchema.nullable(),
      group: z.string().nullable(),
    })
    .nullable(),
  groups: z
    .array(
      z.object({ name: z.string().nullable(), windows: z.array(windowSchema) }),
    )
    .max(ANTIGRAVITY_QUOTA_GROUP_LIMIT),
  openRouter: openRouterSchema.optional(),
  unreadableCount: z.number().int().nonnegative().optional(),
});

/** One visible provider connection in the normalized mobile format. */
export type PicaMobileUsageAccount = z.infer<typeof accountSchema>;

/** Validates a stored snapshot or the answer to a single-card refresh. */
export const picaMobileUsagePayloadSchema = z
  .object({
    readAt: isoTimeSchema,
    connectionId: connectionIdSchema.optional(),
    accounts: z.array(accountSchema).max(PICA_MOBILE_MAXIMUM_USAGE_ACCOUNTS),
  })
  .refine(
    ({ accounts, connectionId }) =>
      connectionId === undefined ||
      (accounts.length <= 1 &&
        accounts.every((account) => account.connectionId === connectionId)),
  );

/** The accounts and server time of a `usage` reply. */
export type PicaMobileUsagePayload = z.infer<
  typeof picaMobileUsagePayloadSchema
>;
