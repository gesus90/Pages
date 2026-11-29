import { z } from "zod";

import { AgentEmployeeError } from "@/backend/error/AgentEmployeeError";
import { holdsNulCharacter } from "@/backend/security/IdentityText";
import {
  AGENT_DOCUMENT_LIMITS,
  isAgentEmployeeAccess,
} from "@/definition/AgentEmployee";
import { AGENT_MEMORY_CHARACTERS } from "@/definition/AgentMemory";
import { readAgentToolGroups } from "@/definition/AgentToolGroups";
import { isPersonColor, readPersonColor } from "@/definition/PersonColor";
import {
  AGENT_VOICE_ID_MAXIMUM,
  AGENT_VOICE_SPEED,
} from "@/definition/SpeechSynthesis";

import { stripCredentials } from "./AgentEmployeeText";

import type {
  AgentEmployeeDocuments,
  AgentEmployeeSettings,
} from "@/definition/AgentEmployee";
import type { AgentEmployeeChange } from "@/backend/database/repositories/employee/AgentEmployeeRepository";
import type { AgentMemoryLimits } from "@/definition/AgentMemory";
import type { PersonColor } from "@/definition/PersonColor";
import type { AgentEmployeeVoice } from "@/definition/SpeechSynthesis";

/** Longest name, username or job title. */
const MAXIMUM_NAME = 200;
/** The characters a username of an agent may use. */
const USERNAME_PATTERN = /^[\p{L}\p{N}._-]{1,64}$/u;

/**
 * The voice of an agent: absent fields keep the defaults, an
 * empty voice ID means the first voice of the instance's model.
 */
const voiceSchema = z.object({
  voiceId: z
    .string()
    .trim()
    .max(AGENT_VOICE_ID_MAXIMUM)
    .regex(/^[^\p{Cc}]*$/u)
    .nullish(),
  voiceSpeedTenths: z
    .number()
    .int()
    .min(AGENT_VOICE_SPEED.minimumTenths)
    .max(AGENT_VOICE_SPEED.maximumTenths)
    .nullish(),
});

/** What an administrator creates or saves for an agent. */
export interface AgentEmployeeInput {
  readonly displayName: string;
  readonly username: string;
  /** The job title, apart from the role. */
  readonly position: string | null;
  readonly avatarColor: PersonColor | null;
  /** The agent's normal role. */
  readonly roleId: string;
  /** An explicit request to change the administrator rights of this agent. */
  readonly hasAdministratorRights?: boolean | undefined;
  readonly departments: readonly string[];
  readonly settings: AgentEmployeeSettings;
  readonly documents: AgentEmployeeDocuments;
  /** `MEMORY.md`; `null` leaves it unchanged. */
  readonly memory: string | null;
  /** `DREAM.md`; `null` leaves it unchanged. */
  readonly dream: string | null;
  /** The character limits of both files. */
  readonly limits: AgentMemoryLimits;
  /** Whether the nightly dream run is on. */
  readonly isLearningEnabled: boolean;
  readonly voice: AgentEmployeeVoice;
}

/** The character limits as the panel sends them; absent ones take the start values. */
const limitsInput = z.object({
  memoryCharacters: z.coerce
    .number()
    .int()
    .min(AGENT_MEMORY_CHARACTERS.memoryMinimum)
    .max(AGENT_MEMORY_CHARACTERS.memoryMaximum)
    .default(AGENT_MEMORY_CHARACTERS.memoryDefault),
  dreamCharacters: z.coerce
    .number()
    .int()
    .min(AGENT_MEMORY_CHARACTERS.dreamMinimum)
    .max(AGENT_MEMORY_CHARACTERS.dreamMaximum)
    .default(AGENT_MEMORY_CHARACTERS.dreamDefault),
});

function readRequiredName(input: unknown): string {
  if (typeof input !== "string") throw new AgentEmployeeError("invalidInput");
  const text = input.trim();
  if (text === "" || text.length > MAXIMUM_NAME || holdsNulCharacter(text))
    throw new AgentEmployeeError("invalidInput");
  return text;
}

function readOptionalName(input: unknown): string | null {
  if (input === null || input === undefined || input === "") return null;
  if (typeof input !== "string") throw new AgentEmployeeError("invalidInput");
  const text = input.trim();
  if (text.length > MAXIMUM_NAME || holdsNulCharacter(text))
    throw new AgentEmployeeError("invalidInput");
  return text === "" ? null : text;
}

function readDocument(input: unknown, maximum: number): string {
  if (input === undefined || input === null) return "";
  if (typeof input !== "string" || holdsNulCharacter(input))
    throw new AgentEmployeeError("invalidInput");
  const text = stripCredentials(input.replace(/\r\n/gu, "\n"));
  if (Array.from(text).length > maximum)
    throw new AgentEmployeeError("invalidInput");
  return text;
}

function readSettings(input: Record<string, unknown>): AgentEmployeeSettings {
  const { connectionId, model, reasoningEffort, access } = input;
  const disabledToolGroups = readAgentToolGroups(input.disabledToolGroups);
  if (
    typeof connectionId !== "string" ||
    connectionId === "" ||
    typeof model !== "string" ||
    model === "" ||
    model.length > 300 ||
    !isAgentEmployeeAccess(access) ||
    disabledToolGroups === null ||
    (reasoningEffort !== null &&
      reasoningEffort !== undefined &&
      reasoningEffort !== "" &&
      (typeof reasoningEffort !== "string" || reasoningEffort.length > 40))
  )
    throw new AgentEmployeeError("invalidInput");
  return {
    connectionId,
    claudeMonthlyCostLimitUsd: readClaudeMonthlyLimit(
      input.claudeMonthlyCostLimitUsd,
    ),
    model,
    reasoningEffort:
      typeof reasoningEffort === "string" && reasoningEffort !== ""
        ? reasoningEffort
        : null,
    access,
    disabledToolGroups,
  };
}

function readVoice(
  input: Readonly<Record<string, unknown>>,
): AgentEmployeeVoice {
  const voice = voiceSchema.safeParse({
    voiceId: input.voiceId,
    voiceSpeedTenths: input.voiceSpeedTenths,
  });
  if (!voice.success) throw new AgentEmployeeError("invalidInput");
  const { voiceId, voiceSpeedTenths } = voice.data;
  return {
    voiceId: voiceId === "" ? null : (voiceId ?? null),
    speedTenths: voiceSpeedTenths ?? AGENT_VOICE_SPEED.defaultTenths,
  };
}

function readDepartments(input: unknown): readonly string[] {
  if (input === undefined || input === null) return [];
  if (
    !Array.isArray(input) ||
    input.length > 100 ||
    !input.every((entry): entry is string => typeof entry === "string")
  )
    throw new AgentEmployeeError("invalidInput");
  return [...new Set(input)];
}

/** Reads `MEMORY.md` or `DREAM.md`; the limit of the agent is checked where it is stored. */
function readMemoryFile(input: unknown, maximum: number): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== "string" || holdsNulCharacter(input))
    throw new AgentEmployeeError("invalidInput");
  const text = stripCredentials(input.replace(/\r\n/gu, "\n"));
  if (Array.from(text).length > maximum)
    throw new AgentEmployeeError("invalidInput");
  return text;
}

function readLimits(
  fields: Readonly<Record<string, unknown>>,
): AgentMemoryLimits {
  const parsed = limitsInput.safeParse({
    memoryCharacters: fields.memoryCharacters ?? undefined,
    dreamCharacters: fields.dreamCharacters ?? undefined,
  });
  if (!parsed.success) throw new AgentEmployeeError("invalidInput");
  return parsed.data;
}

/**
 * Reads the fields of the agent panel from an untrusted source.
 * @param input - The decoded fields.
 * @returns The checked input; credentials are removed from every document.
 * @throws {AgentEmployeeError} `invalidInput` for anything outside the limits.
 */
export function readAgentEmployeeInput(input: unknown): AgentEmployeeInput {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new AgentEmployeeError("invalidInput");
  const fields: Readonly<Record<string, unknown>> = Object.fromEntries(
    Object.entries(input),
  );
  const username = readRequiredName(fields.username);
  if (!USERNAME_PATTERN.test(username))
    throw new AgentEmployeeError("invalidInput");
  if (
    fields.avatarColor !== null &&
    fields.avatarColor !== undefined &&
    fields.avatarColor !== "" &&
    !isPersonColor(fields.avatarColor)
  )
    throw new AgentEmployeeError("invalidInput");
  const roleId: unknown = fields.roleId;
  if (typeof roleId !== "string" || roleId === "")
    throw new AgentEmployeeError("invalidInput");
  const { hasAdministratorRights } = fields;
  if (
    hasAdministratorRights !== undefined &&
    typeof hasAdministratorRights !== "boolean"
  )
    throw new AgentEmployeeError("invalidInput");
  return {
    displayName: readRequiredName(fields.displayName),
    username,
    position: readOptionalName(fields.position),
    avatarColor: readPersonColor(fields.avatarColor),
    roleId,
    hasAdministratorRights,
    departments: readDepartments(fields.departments),
    settings: readSettings(fields),
    documents: {
      soul: readDocument(fields.soul, AGENT_DOCUMENT_LIMITS.soulCharacters),
      instructions: readDocument(
        fields.instructions,
        AGENT_DOCUMENT_LIMITS.instructionsCharacters,
      ),
    },
    memory: readMemoryFile(
      fields.memory,
      AGENT_MEMORY_CHARACTERS.memoryMaximum,
    ),
    dream: readMemoryFile(fields.dream, AGENT_MEMORY_CHARACTERS.dreamMaximum),
    limits: readLimits(fields),
    isLearningEnabled: fields.isLearningEnabled !== false,
    voice: readVoice(fields),
  };
}

/** Empty disables the Claude-only budget. */
function readClaudeMonthlyLimit(input: unknown): number | null | undefined {
  if (input === undefined) return undefined;
  if (input === null || input === "") return null;
  const numeric = typeof input === "string" ? Number(input) : input;
  if (typeof numeric !== "number" || !Number.isFinite(numeric) || numeric < 0)
    throw new AgentEmployeeError("invalidInput");
  return numeric;
}

/** The persisted shape of an agent's configuration, taken from a validated input. */
export function employeeChange(input: AgentEmployeeInput): AgentEmployeeChange {
  return {
    connectionId: input.settings.connectionId,
    claudeMonthlyCostLimitUsd: input.settings.claudeMonthlyCostLimitUsd,
    model: input.settings.model,
    reasoningEffort: input.settings.reasoningEffort,
    access: input.settings.access,
    hasAdministratorRights: input.hasAdministratorRights,
    disabledToolGroups: input.settings.disabledToolGroups,
    soul: input.documents.soul,
    instructions: input.documents.instructions,
    isLearningEnabled: input.isLearningEnabled,
    voiceId: input.voice.voiceId,
    voiceSpeedTenths: input.voice.speedTenths,
    memoryCharacters: input.limits.memoryCharacters,
    dreamCharacters: input.limits.dreamCharacters,
  };
}
