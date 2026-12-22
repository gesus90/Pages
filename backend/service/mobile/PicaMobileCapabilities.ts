import { logCaughtError } from "@/backend/logging/Logger";
import { PICA_MOBILE_CAPABILITY } from "@/definition/PicaMobileProtocol";

import type { PicaMobileCapability } from "@/definition/PicaMobileProtocol";
import type { PicaMobileConnectionOptions } from "./PicaMobileConnection";
import type { PicaMobileSessionIdentity } from "./PicaMobileDashboardProvider";

// `speech.v1` is named only while a speech model is set up for the account.
async function isSpeechAvailable(
  options: Pick<PicaMobileConnectionOptions, "speech">,
  session: PicaMobileSessionIdentity,
): Promise<boolean> {
  if (options.speech === undefined) return false;
  try {
    return await options.speech.isAvailable(session);
  } catch (error: unknown) {
    logCaughtError("PicaMobileConnection", error);

    return false;
  }
}

// `plans.control.v1`, `plans.edit.v1` and `plans.team.v1` are named only
// while the plans provider offers run control, plan editing and reading the
// runs of a team; `plans.control.release.v1` also needs the step details,
// whose flow carries the reservations to release.
function planCapabilities(
  plans: PicaMobileConnectionOptions["plans"],
): readonly PicaMobileCapability[] {
  if (plans === undefined) return [];
  return [
    PICA_MOBILE_CAPABILITY.PLANS_V1,
    PICA_MOBILE_CAPABILITY.PLANS_FLOW_V1,
    ...(plans.supportsFlowDetails === true
      ? [PICA_MOBILE_CAPABILITY.PLANS_FLOW_DETAILS_V1]
      : []),
    ...(plans.readsTeamRuns === true
      ? [PICA_MOBILE_CAPABILITY.PLANS_TEAM_V1]
      : []),
    ...(plans.control === undefined
      ? []
      : [PICA_MOBILE_CAPABILITY.PLANS_CONTROL_V1]),
    ...(plans.control?.supportsRelease === true &&
    plans.supportsFlowDetails === true
      ? [PICA_MOBILE_CAPABILITY.PLANS_CONTROL_RELEASE_V1]
      : []),
    ...(plans.edit === undefined ? [] : [PICA_MOBILE_CAPABILITY.PLANS_EDIT_V1]),
    ...(plans.edit?.supportsModels === true
      ? [PICA_MOBILE_CAPABILITY.PLANS_EDIT_MODELS_V1]
      : []),
  ];
}

// `pica.settings.v1` is named only while the account is an agent administrator.
async function isPicaSettingsAvailable(
  picaSettings: PicaMobileConnectionOptions["picaSettings"],
  session: PicaMobileSessionIdentity,
): Promise<boolean> {
  if (picaSettings === undefined) return false;
  try {
    return await picaSettings.isAvailable(session);
  } catch (error: unknown) {
    logCaughtError("PicaMobileConnection", error);
    return false;
  }
}

async function isUsageAvailable(
  usage: PicaMobileConnectionOptions["usage"],
): Promise<boolean> {
  try {
    return usage !== undefined && (await usage.isAvailable());
  } catch (error: unknown) {
    logCaughtError("PicaMobileConnection", error);
    return false;
  }
}

async function notificationCapabilities(
  notifications: PicaMobileConnectionOptions["notifications"],
): Promise<readonly PicaMobileCapability[]> {
  if (notifications === undefined) return [];
  const capabilities: PicaMobileCapability[] = [
    PICA_MOBILE_CAPABILITY.NOTIFICATIONS_V1,
    PICA_MOBILE_CAPABILITY.NOTIFICATIONS_TEAM_V1,
  ];
  try {
    if (await notifications.isPushAvailable()) {
      capabilities.push(PICA_MOBILE_CAPABILITY.NOTIFICATIONS_PUSH_FCM);
    }
  } catch (error: unknown) {
    logCaughtError("PicaMobileConnection", error);
  }
  return capabilities;
}

/**
 * Reads the extensions a connection answers, for its `connected` message.
 * @param options - The providers of the connection; each one that is present
 * adds its extension.
 * @param session - The account and session the connection authenticated
 * with; `speech.v1` and `pica.settings.v1` depend on them.
 * @returns The extensions; a push, speech recognition or administrator
 * right that cannot be decided is not announced.
 */
export async function readPicaMobileCapabilities(
  options: Pick<
    PicaMobileConnectionOptions,
    | "dashboard"
    | "notifications"
    | "plans"
    | "chat"
    | "conversations"
    | "speech"
    | "calendar"
    | "answers"
    | "usage"
    | "tickets"
    | "picaSettings"
  >,
  session: PicaMobileSessionIdentity,
): Promise<readonly PicaMobileCapability[]> {
  const capabilities: PicaMobileCapability[] = [];
  const { dashboard, notifications, plans, chat, conversations } = options;

  if (dashboard !== undefined) {
    capabilities.push(PICA_MOBILE_CAPABILITY.DASHBOARD_V1);
  }

  capabilities.push(...planCapabilities(plans));

  if (chat !== undefined) {
    capabilities.push(PICA_MOBILE_CAPABILITY.CHAT_V1);
  }

  if (chat?.canDelete === true) {
    capabilities.push(PICA_MOBILE_CAPABILITY.CHAT_DELETE);
  }

  if (conversations !== undefined) {
    capabilities.push(
      PICA_MOBILE_CAPABILITY.CONVERSATIONS_V1,
      PICA_MOBILE_CAPABILITY.CONVERSATIONS_MENTIONS_V1,
    );
  }

  if (conversations !== undefined && options.answers !== undefined) {
    capabilities.push(PICA_MOBILE_CAPABILITY.CONVERSATIONS_STREAM_V1);
  }

  if (options.calendar !== undefined) {
    capabilities.push(PICA_MOBILE_CAPABILITY.CALENDAR_V1);
  }

  if (await isSpeechAvailable(options, session)) {
    capabilities.push(PICA_MOBILE_CAPABILITY.SPEECH_V1);
  }

  if (await isUsageAvailable(options.usage)) {
    capabilities.push(PICA_MOBILE_CAPABILITY.USAGE_V1);
  }

  if (options.tickets !== undefined) {
    capabilities.push(PICA_MOBILE_CAPABILITY.TICKETS_V1);
  }

  if (await isPicaSettingsAvailable(options.picaSettings, session)) {
    capabilities.push(PICA_MOBILE_CAPABILITY.PICA_SETTINGS_V1);
  }

  capabilities.push(...(await notificationCapabilities(notifications)));
  return capabilities;
}
