import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import {
  QUOTA_SIMULATION_KEY_PREFIX,
  QUOTA_SIMULATION_MANAGEMENT_KEY_PREFIX,
} from "../../../backend/agents/simulation/QuotaSimulation";
import { InstanceSecretCipher } from "../../../backend/security/InstanceSecretCipher";

import {
  E2E_ACCOUNTS,
  E2E_CLAUDE_READING,
  E2E_CONNECTIONS,
} from "./e2e-fixtures";

import type { SeedContext, SeedCounts } from "./seed-support";

/** The instance key Pages reads beside its data directory to decrypt connection secrets. */
const INSTANCE_KEY_FILE = "github-token.key";
const INSTANCE_KEY_BYTES = 32;
const FIVE_HOURS_MINUTES = 300;
const MINUTE_MS = 60_000;
const SEVEN_DAY_RESET_MS = 3 * 24 * 60 * MINUTE_MS;

const INSERT_CLI_CONNECTION = `
  INSERT INTO agent_connections (
      id,
      name,
      provider,
      cli_logged_in_at,
      cli_account_label,
      created_by,
      created_at,
      updated_by,
      updated_at,
      is_active
  )
  VALUES (
      $id,
      $name,
      $provider,
      $logged_in_at,
      $account_label,
      $created_by,
      $created_at,
      $created_by,
      $created_at,
      TRUE
  );
`;

const INSERT_KEY_CONNECTION = `
  INSERT INTO agent_connections (
      id,
      name,
      provider,
      secret_encrypted,
      openrouter_management_secret_encrypted,
      created_by,
      created_at,
      updated_by,
      updated_at,
      is_active
  )
  VALUES (
      $id,
      $name,
      $provider,
      $secret_encrypted,
      $management_secret_encrypted,
      $created_by,
      $created_at,
      $created_by,
      $created_at,
      TRUE
  );
`;

const INSERT_SCOPE = `
  INSERT INTO agent_connection_scopes (
      connection_id,
      mode
  )
  VALUES (
      $connection_id,
      $mode
  );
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
  );
`;

const INSERT_CLAUDE_PLAN = `
  INSERT INTO claude_connection_plans (
      connection_id,
      plan,
      observed_at
  )
  VALUES (
      $connection_id,
      'max',
      $observed_at
  );
`;

const INSERT_CLAUDE_WINDOW = `
  INSERT INTO claude_connection_quota_windows (
      connection_id,
      window_kind,
      used_percentage,
      resets_at,
      observed_at
  )
  VALUES (
      $connection_id,
      $window_kind,
      $used_percentage,
      $resets_at,
      $observed_at
  );
`;

const INSERT_MEASUREMENT = `
  INSERT INTO agent_quota_measurements (
      connection_id,
      observed_at,
      credential_revision,
      windows
  )
  VALUES (
      $connection_id,
      $observed_at,
      $credential_revision,
      CAST($windows AS JSONB)
  );
`;

/**
 * Creates the instance key the server uses to decrypt connection secrets.
 * @returns The cipher bound to that key.
 */
async function instanceCipher(
  dataDirectory: string,
): Promise<InstanceSecretCipher> {
  const key = randomBytes(INSTANCE_KEY_BYTES);
  await writeFile(
    path.join(dataDirectory, INSTANCE_KEY_FILE),
    `${key.toString("hex")}\n`,
    { mode: 0o600, flag: "wx" },
  );
  return new InstanceSecretCipher(key);
}

async function seedConnections(context: SeedContext): Promise<void> {
  const { database, clock } = context;
  const { claude, openRouter } = E2E_CONNECTIONS;
  const createdAt = clock.afterDays(-3);
  const common = { created_by: E2E_ACCOUNTS.admin.id, created_at: createdAt };
  await database.execute(INSERT_CLI_CONNECTION, {
    ...common,
    id: claude.id,
    name: claude.name,
    provider: claude.provider,
    logged_in_at: createdAt,
    account_label: claude.accountLabel,
  });
  const cipher = await instanceCipher(context.dataDirectory);
  await database.execute(INSERT_KEY_CONNECTION, {
    ...common,
    id: openRouter.id,
    name: openRouter.name,
    provider: openRouter.provider,
    secret_encrypted: cipher.encrypt(
      openRouter.id,
      `${QUOTA_SIMULATION_KEY_PREFIX}${openRouter.id}`,
    ),
    management_secret_encrypted: cipher.encrypt(
      `openrouter-management:${openRouter.id}`,
      `${QUOTA_SIMULATION_MANAGEMENT_KEY_PREFIX}${openRouter.id}`,
    ),
  });
  await database.execute(INSERT_SCOPE, {
    connection_id: claude.id,
    mode: "restricted",
  });
  for (const account of [E2E_ACCOUNTS.admin, E2E_ACCOUNTS.userA])
    await database.execute(INSERT_SCOPE_TARGET, {
      connection_id: claude.id,
      target_id: account.id,
    });
  await database.execute(INSERT_SCOPE, {
    connection_id: openRouter.id,
    mode: "global",
  });
}

/**
 * The measured pace of the 5-hour window: at its reset it leaves exactly the
 * forecast of the dataset, `(100 - used) - rate × (reset - measured)`.
 */
function fiveHourMeasurement(measuredAt: number, resetsAt: string): string {
  const reading = E2E_CLAUDE_READING;
  const used = reading.fiveHourUsedPercent;
  return JSON.stringify({
    five_hour: {
      resetsAt,
      durationMinutes: FIVE_HOURS_MINUTES,
      used,
      pace: {
        measuredAt,
        rate: reading.fiveHourRate,
        isNewWindow: false,
        wasDepleting: false,
      },
      points: [
        [measuredAt - 20 * MINUTE_MS, used - 2.4],
        [measuredAt - 10 * MINUTE_MS, used - 1.2],
        [measuredAt, used],
      ],
    },
  });
}

async function seedClaudeReading(context: SeedContext): Promise<void> {
  const { database, clock } = context;
  const connectionId = E2E_CONNECTIONS.claude.id;
  const reading = E2E_CLAUDE_READING;
  const measuredAt = Date.parse(clock.afterMinutes(-1));
  const observedAt = new Date(measuredAt).toISOString();
  const fiveHourReset = new Date(
    measuredAt + reading.fiveHourResetAfterMs,
  ).toISOString();
  await database.execute(INSERT_CLAUDE_PLAN, {
    connection_id: connectionId,
    observed_at: observedAt,
  });
  for (const window of [
    {
      kind: "five_hour",
      used: reading.fiveHourUsedPercent,
      resetsAt: fiveHourReset,
    },
    {
      kind: "seven_day",
      used: reading.sevenDayUsedPercent,
      resetsAt: new Date(measuredAt + SEVEN_DAY_RESET_MS).toISOString(),
    },
  ])
    await database.execute(INSERT_CLAUDE_WINDOW, {
      connection_id: connectionId,
      window_kind: window.kind,
      used_percentage: window.used,
      resets_at: window.resetsAt,
      observed_at: observedAt,
    });
  await database.execute(INSERT_MEASUREMENT, {
    connection_id: connectionId,
    observed_at: measuredAt,
    credential_revision: context.clock.afterDays(-3),
    windows: fiveHourMeasurement(measuredAt, fiveHourReset),
  });
}

/**
 * Writes the two AI accounts of the quota cards and the stored Claude reading.
 * @param context - The database, the data directory and the fixed clock.
 * @returns What was written.
 * @remarks
 * E2E Claude is shared with the administrator and E2E Anna only, so E2E Ben
 * has no Claude card; E2E OpenRouter is shared with everyone, and only the
 * administrator sees its account credit. The Claude reading carries a
 * measured pace whose forecast is 40.5 percent; Pages shows it for 30
 * minutes after the measurement. OpenRouter keeps its readings in memory, so
 * its card has figures after the first refresh; its keys name the simulated
 * connection, which answers every query of the quota simulation. No query
 * reaches a provider.
 */
export async function seedQuota(context: SeedContext): Promise<SeedCounts> {
  await seedConnections(context);
  await seedClaudeReading(context);
  return { connections: 2, quotaWindows: 2, quotaMeasurements: 1 };
}
