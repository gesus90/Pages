import { randomBytes } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";

import { z } from "zod";

import { PasswordHasher } from "../../backend/auth/PasswordHasher";
import { toPicaMobileRunStatus } from "../../backend/service/mobile/PicaMobileRunMapping";
import { AGENT_SIMULATION_SCENARIOS } from "../../definition/AgentSimulation";

import { simulationFiles } from "./e2e-instance-config";
import {
  isActiveRunStatus,
  markPlanRunFailed,
  planRuns,
  stopPlanRun,
} from "./e2e-plan-runs";
import { E2E_ACCOUNT_KEYS, E2E_ACCOUNTS, E2E_PLANS } from "./seed/e2e-fixtures";

import type { Database } from "../../backend/database/Database";
import type { AgentPlanRun } from "../../definition/AgentPlan";
import type { E2eRunPaths } from "./e2e-run-directory";
import type { E2eAccountKey } from "./seed/e2e-fixtures";

const PASSWORD_BYTES = 12;
/** The longest wait `time.advance` makes; the runner gives an action 120 seconds. */
const MAXIMUM_ADVANCE_MS = 60_000;

const CHANGE_PASSWORD = `
  UPDATE users
  SET password_hash = $password_hash,
      must_change_password = 0,
      updated_at = utc_now()
  WHERE id = $id;
`;

const END_SESSIONS = `
  DELETE FROM sessions
  WHERE user_id = $user_id;
`;

const SELECT_SCOPE = `
  SELECT
      mode
  FROM agent_connection_scopes
  WHERE connection_id = $connection_id;
`;

const RESTRICT_SCOPE = `
  UPDATE agent_connection_scopes
  SET mode = 'restricted'
  WHERE connection_id = $connection_id;
`;

const INSERT_SCOPE_TARGET = `
  INSERT INTO agent_connection_scope_targets (
      connection_id,
      kind,
      target_id
  )
  VALUES (
      $connection_id,
      'person',
      $target_id
  )
  ON CONFLICT DO NOTHING;
`;

const DELETE_SCOPE_TARGET = `
  DELETE FROM agent_connection_scope_targets
  WHERE connection_id = $connection_id
      AND kind = 'person'
      AND target_id = $target_id;
`;

/** What the control actions need of the running instance. */
export interface E2eControlHost {
  /** The connection of the owner to the database of the instance. */
  readonly database: Database | null;
  readonly runPaths: E2eRunPaths;
  restartApi(): Promise<void>;
  replacePassword(username: string, password: string): Promise<void>;
}

/** An action the instance refused, with the code the runner reads. */
export class ControlActionError extends Error {
  public readonly code: string;

  public constructor(code: string, message = code) {
    super(message);
    this.name = "ControlActionError";
    this.code = code;
  }
}

/** One control action: it reads its parameters and returns its result. */
export type ControlAction = (
  host: E2eControlHost,
  params: unknown,
) => Promise<unknown>;

/** Control actions by their name. */
export type ControlActions = Readonly<Record<string, ControlAction>>;

/**
 * Reads the parameters of an action.
 * @param schema - What the action accepts.
 * @param params - What the runner sent.
 * @returns The parameters.
 * @throws {ControlActionError} `invalid_params` for anything else.
 */
export function readParams<Params>(
  schema: z.ZodType<Params>,
  params: unknown,
): Params {
  const parsed = schema.safeParse(params ?? {});
  if (!parsed.success) throw new ControlActionError("invalid_params");
  return parsed.data;
}

/**
 * The database of the ready instance.
 * @param host - The instance.
 * @returns Its database.
 * @throws {ControlActionError} `instance_not_ready` before the instance is ready.
 */
export function databaseOf(host: E2eControlHost): Database {
  if (host.database === null)
    throw new ControlActionError("instance_not_ready");
  return host.database;
}

function isAccountKey(value: string): value is E2eAccountKey {
  return E2E_ACCOUNT_KEYS.some((key) => key === value);
}

/**
 * The account of a role of the descriptor, such as `userA`.
 * @param role - The role.
 * @returns The account of the fixtures.
 * @throws {ControlActionError} `unknown_account` for another name.
 */
export function accountOf(role: string): (typeof E2E_ACCOUNTS)[E2eAccountKey] {
  if (!isAccountKey(role)) throw new ControlActionError("unknown_account");
  return E2E_ACCOUNTS[role];
}

/**
 * The role of an account, as the descriptor names it.
 * @param userId - The account.
 * @returns The role, or the identifier for an account of no role.
 */
export function roleOf(userId: string): string {
  return (
    E2E_ACCOUNT_KEYS.find((key) => E2E_ACCOUNTS[key].id === userId) ?? userId
  );
}

/** A plan of the fixtures, named by its identifier or its name. */
function planOf(plan: string): { readonly id: string; readonly name: string } {
  const found = Object.values(E2E_PLANS).find(
    (entry) => entry.id === plan || entry.name === plan,
  );
  if (found === undefined) throw new ControlActionError("unknown_plan");
  return found;
}

const RUN_STATUSES: readonly AgentPlanRun["status"][] = [
  "running",
  "pausing",
  "paused",
  "stopping",
  "succeeded",
  "failed",
  "cancelled",
  "work_done_closeout_open",
];

function mobileRunStatus(status: string): string {
  const known = RUN_STATUSES.find((entry) => entry === status);
  return known === undefined ? status : toPicaMobileRunStatus(known);
}

/** Writes a steering file so the instance never reads half of it. */
async function writeSteering(file: string, text: string): Promise<void> {
  const pending = `${file}.${String(process.pid)}.tmp`;
  await writeFile(pending, text, { mode: 0o600 });
  await rename(pending, file);
}

async function completePasswordChange(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { role } = readParams(z.object({ role: z.string() }), params);
  const account = accountOf(role);
  const database = databaseOf(host);
  const password = randomBytes(PASSWORD_BYTES).toString("base64url");
  await database.execute(CHANGE_PASSWORD, {
    id: account.id,
    password_hash: await new PasswordHasher().hash(password),
  });
  // A change in the web ends the other sessions of the account as well.
  await database.execute(END_SESSIONS, { user_id: account.id });
  await host.replacePassword(account.username, password);
  return { password };
}

async function listRuns(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { planId, owner } = readParams(
    z.object({ planId: z.string(), owner: z.string().nullish() }),
    params,
  );
  const ownerId =
    owner === undefined || owner === null ? null : accountOf(owner).id;
  const runs = await planRuns(databaseOf(host), planOf(planId).id);
  return runs
    .filter((run) => ownerId === null || run.userId === ownerId)
    .map((run) => ({
      id: run.id,
      status: mobileRunStatus(run.status),
      owner: roleOf(run.userId),
    }));
}

async function setRunStatus(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { plan, status, account } = readParams(
    z.object({
      plan: z.string(),
      status: z.enum(["failed", "cancelled"]),
      account: z.string(),
    }),
    params,
  );
  const database = databaseOf(host);
  const ownerId = accountOf(account).id;
  const latest = (await planRuns(database, planOf(plan).id))
    .filter((run) => run.userId === ownerId)
    .at(-1);
  if (latest === undefined) throw new ControlActionError("run_not_found");
  if (isActiveRunStatus(latest.status)) await stopPlanRun(database, latest.id);
  if (status === "failed") await markPlanRunFailed(database, latest.id);
  return {};
}

async function setProvider(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const rule = readParams(
    z.object({
      connectionId: z.string().min(1),
      mode: z.enum(["ok", "fail", "slow"]),
      remainingPercent: z.number().finite().min(0).max(100).optional(),
      delayMs: z.number().int().min(0).max(600_000).optional(),
    }),
    params,
  );
  const file = simulationFiles(host.runPaths).quota;
  const current: unknown = await readFile(file, "utf8")
    .then((text): unknown => JSON.parse(text))
    .catch(() => null);
  const stored = z
    .object({ connections: z.record(z.string(), z.unknown()) })
    .safeParse(current);
  const { connectionId, ...answer } = rule;
  const connections = {
    ...(stored.success ? stored.data.connections : {}),
    [connectionId]: answer,
  };
  await writeSteering(file, `${JSON.stringify({ connections }, null, 2)}\n`);
  return {};
}

async function revokeAccess(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { connectionId, account } = readParams(
    z.object({ connectionId: z.string().min(1), account: z.string() }),
    params,
  );
  const revoked = accountOf(account);
  const database = databaseOf(host);
  const [scope] = await database.query(SELECT_SCOPE, {
    connection_id: connectionId,
  });
  if (scope === undefined) throw new ControlActionError("unknown_connection");
  // A card shared with everyone becomes one shared with every other account.
  if (scope[0] === "global") {
    await database.execute(RESTRICT_SCOPE, { connection_id: connectionId });
    for (const key of E2E_ACCOUNT_KEYS)
      await database.execute(INSERT_SCOPE_TARGET, {
        connection_id: connectionId,
        target_id: E2E_ACCOUNTS[key].id,
      });
  }
  await database.execute(DELETE_SCOPE_TARGET, {
    connection_id: connectionId,
    target_id: revoked.id,
  });
  return {};
}

async function advanceTime(
  _: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { milliseconds } = readParams(
    z.object({
      milliseconds: z.number().int().min(0).max(MAXIMUM_ADVANCE_MS),
    }),
    params,
  );
  // The instance has no simulated clock: the wait lets the intervals of
  // Pages, such as the 15 seconds between two quota queries, pass for real.
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
  return { advancedMs: milliseconds };
}

async function setAgentScenario(
  host: E2eControlHost,
  params: unknown,
): Promise<unknown> {
  const { scenario } = readParams(
    z.object({ scenario: z.enum(AGENT_SIMULATION_SCENARIOS) }),
    params,
  );
  await writeSteering(
    simulationFiles(host.runPaths).agentScenario,
    `${scenario}\n`,
  );
  return {};
}

async function restartInstance(host: E2eControlHost): Promise<unknown> {
  await host.restartApi();
  return {};
}

/**
 * The control actions on the instance, its accounts, plans and providers.
 * @remarks
 * `time.advance` waits in real time; the other actions change the instance
 * through its database, the command queue of the plan engine or the
 * steering files of the simulations.
 */
export const INSTANCE_CONTROL_ACTIONS: ControlActions = {
  "instance.restart": restartInstance,
  "account.completePasswordChange": completePasswordChange,
  "plan.setRunStatus": setRunStatus,
  "plan.listRuns": listRuns,
  "usage.setProvider": setProvider,
  "usage.revokeAccess": revokeAccess,
  "time.advance": advanceTime,
  "agent.scenario": setAgentScenario,
};
