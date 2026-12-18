import { E2E_ACCOUNTS, E2E_CONNECTIONS } from "./e2e-fixtures";

import type { SeedContext, SeedCounts } from "./seed-support";

const INSERT_CONNECTION = `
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

const INSERT_CODEX_QUOTA = `
  INSERT INTO codex_connection_quotas (
      connection_id,
      plan,
      is_limit_reached,
      observed_at
  )
  VALUES (
      $connection_id,
      'plus',
      FALSE,
      $observed_at
  );
`;

const INSERT_CODEX_WINDOW = `
  INSERT INTO codex_connection_quota_windows (
      connection_id,
      window_kind,
      used_percent,
      duration_minutes,
      resets_at
  )
  VALUES (
      $connection_id,
      $window_kind,
      $used_percent,
      $duration_minutes,
      $resets_at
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

/**
 * Writes two stored AI accounts with usage windows.
 * @param context - The database and the fixed clock.
 * @returns What was written.
 * @remarks
 * The Codex account is shared with everyone, the Claude account only with the
 * administrator, so the quota cards differ by account. The figures are stored
 * readings; no provider is asked, and a refresh in the simulated instance
 * reaches no provider either.
 */
export async function seedQuota(context: SeedContext): Promise<SeedCounts> {
  const { database, clock } = context;
  const observedAt = clock.afterMinutes(-5);
  for (const connection of Object.values(E2E_CONNECTIONS)) {
    await database.execute(INSERT_CONNECTION, {
      id: connection.id,
      name: connection.name,
      provider: connection.provider,
      logged_in_at: clock.afterDays(-3),
      account_label: connection.accountLabel,
      created_by: E2E_ACCOUNTS.admin.id,
      created_at: clock.afterDays(-3),
    });
    await database.execute(INSERT_SCOPE, {
      connection_id: connection.id,
      mode: connection.scope,
    });
  }
  await database.execute(INSERT_SCOPE_TARGET, {
    connection_id: E2E_CONNECTIONS.claude.id,
    target_id: E2E_ACCOUNTS.admin.id,
  });
  await seedCodexWindows(context, observedAt);
  await seedClaudeWindows(context, observedAt);
  return { connections: 2, quotaWindows: 4 };
}

async function seedCodexWindows(
  context: SeedContext,
  observedAt: string,
): Promise<void> {
  const { database, clock } = context;
  const connectionId = E2E_CONNECTIONS.codex.id;
  await database.execute(INSERT_CODEX_QUOTA, {
    connection_id: connectionId,
    observed_at: observedAt,
  });
  await database.execute(INSERT_CODEX_WINDOW, {
    connection_id: connectionId,
    window_kind: "primary",
    used_percent: 35,
    duration_minutes: 300,
    resets_at: clock.afterMinutes(120),
  });
  await database.execute(INSERT_CODEX_WINDOW, {
    connection_id: connectionId,
    window_kind: "secondary",
    used_percent: 62,
    duration_minutes: 10_080,
    resets_at: clock.afterDays(4),
  });
}

async function seedClaudeWindows(
  context: SeedContext,
  observedAt: string,
): Promise<void> {
  const { database, clock } = context;
  const connectionId = E2E_CONNECTIONS.claude.id;
  await database.execute(INSERT_CLAUDE_PLAN, {
    connection_id: connectionId,
    observed_at: observedAt,
  });
  await database.execute(INSERT_CLAUDE_WINDOW, {
    connection_id: connectionId,
    window_kind: "five_hour",
    used_percentage: 48.5,
    resets_at: clock.afterMinutes(90),
    observed_at: observedAt,
  });
  await database.execute(INSERT_CLAUDE_WINDOW, {
    connection_id: connectionId,
    window_kind: "seven_day",
    used_percentage: 21,
    resets_at: clock.afterDays(3),
    observed_at: observedAt,
  });
}
