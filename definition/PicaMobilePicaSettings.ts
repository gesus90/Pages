import { z } from "zod";

import { AGENT_CONNECTION_LOCATIONS, isAgentProvider } from "./AgentConnection";

import type { AgentProviderId } from "./AgentConnection";

// The same bounds the save form of the web settings accepts.
const connectionIdSchema = z.string().min(1).max(100);
const modelIdSchema = z.string().min(1).max(500);
const reasoningEffortSchema = z.string().min(1).max(100);
const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * Validates the requests of `pica.settings.v1`, including their exact payload fields.
 * @remarks
 * `pica_settings_save` names the revision the client read. `model` and
 * `reasoningEffort` only apply with `isEnabled: true`; switching Pica off
 * keeps the stored selection, so `model` may then be `null`.
 * `reasoningEffort: null` is the default of the connection.
 */
export const picaMobilePicaSettingsRequestSchema = z.discriminatedUnion(
  "type",
  [
    z.object({
      type: z.literal("pica_settings_get"),
      payload: z.strictObject({}),
    }),
    z.object({
      type: z.literal("pica_settings_save"),
      payload: z.strictObject({
        isEnabled: z.boolean(),
        model: z
          .strictObject({
            connectionId: connectionIdSchema,
            model: modelIdSchema,
          })
          .nullable(),
        reasoningEffort: reasoningEffortSchema.nullable(),
        expectedRevision: revisionSchema,
      }),
    }),
  ],
);

/** One request of `pica.settings.v1`. */
export type PicaMobilePicaSettingsRequest = z.infer<
  typeof picaMobilePicaSettingsRequestSchema
>;

const connectionFields = {
  connectionId: z.string().min(1),
  connectionName: z.string(),
  location: z.enum(AGENT_CONNECTION_LOCATIONS),
  provider: z.custom<AgentProviderId>(isAgentProvider).optional(),
};

/**
 * Validates the payload of `pica_settings`, the answer to both requests.
 * @remarks
 * `connections` lists only the models Pica can run by its central model
 * rule, on the connections the administrator may use. `selection` is the
 * stored choice even when it is no longer listed (`isListed: false`).
 * `error` is a safe code of Pages, never a path or a provider text. Nothing
 * carries a key, a token or the content of a configuration.
 */
export const picaMobilePicaSettingsPayloadSchema = z.strictObject({
  isEnabled: z.boolean(),
  revision: revisionSchema,
  selection: z
    .strictObject({
      ...connectionFields,
      model: z.string().min(1),
      label: z.string(),
      reasoningEffort: z.string().nullable(),
      reasoningOffered: z.boolean(),
      isListed: z.boolean(),
    })
    .nullable(),
  error: z
    .string()
    .regex(/^[A-Za-z]{1,64}$/u)
    .nullable(),
  connections: z.array(
    z.strictObject({
      ...connectionFields,
      models: z.array(
        z.strictObject({
          model: z.string().min(1),
          label: z.string(),
          reasoningEfforts: z.array(z.string()),
        }),
      ),
    }),
  ),
});

/** The payload of `pica_settings`. */
export type PicaMobilePicaSettingsPayload = z.infer<
  typeof picaMobilePicaSettingsPayloadSchema
>;

/** The stored selection in `pica_settings`. */
export type PicaMobilePicaSettingsSelection = NonNullable<
  PicaMobilePicaSettingsPayload["selection"]
>;

/** One selectable connection with its models in `pica_settings`. */
export type PicaMobilePicaSettingsConnection =
  PicaMobilePicaSettingsPayload["connections"][number];
