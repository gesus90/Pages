import { PasswordHasher } from "../../../backend/auth/PasswordHasher";

import { E2E_ACCOUNTS } from "./e2e-fixtures";
import { seedAccess } from "./seed-access";
import { seedCalendar } from "./seed-calendar";
import { seedChat } from "./seed-chat";
import { seedConversations } from "./seed-conversations";
import { seedPlans } from "./seed-plans";
import { seedProjects } from "./seed-projects";
import { seedQuota } from "./seed-quota";
import { SeedClock } from "./seed-support";

import type { Database } from "../../../backend/database/Database";
import type { SeedContext, SeedCounts } from "./seed-support";

/** What the seed needs from the run. */
export interface E2eSeedInput {
  readonly database: Database;
  readonly dataDirectory: string;
  /** The directory the plan workspace is registered for; created by the seed. */
  readonly workspaceDirectory: string;
  /** Passwords by username; every account of the fixtures needs one. */
  readonly passwords: ReadonlyMap<string, string>;
  /** The moment all relative times refer to. */
  readonly reference: Date;
}

async function hashPasswords(
  passwords: ReadonlyMap<string, string>,
): Promise<ReadonlyMap<string, string>> {
  const hasher = new PasswordHasher();
  const hashes = new Map<string, string>();
  for (const account of Object.values(E2E_ACCOUNTS)) {
    const password = passwords.get(account.username);
    if (password === undefined)
      throw new Error(`No password for ${account.username}.`);
    hashes.set(account.username, await hasher.hash(password));
  }
  return hashes;
}

/**
 * Writes the whole test data into a migrated, empty database.
 * @param input - The database, the data directory, the passwords and the reference time.
 * @returns How many rows of each kind were written.
 * @remarks
 * Every identifier and text is fixed and every time is an offset from the
 * reference time, so two runs of the same commit write the same data. The
 * order follows the references between the parts: accounts first, then the
 * projects and tickets they belong to, then everything that names both.
 */
export async function seedE2eData(input: E2eSeedInput): Promise<SeedCounts> {
  const context: SeedContext = {
    database: input.database,
    dataDirectory: input.dataDirectory,
    workspaceDirectory: input.workspaceDirectory,
    clock: new SeedClock(input.reference),
    passwordHashes: await hashPasswords(input.passwords),
  };
  const steps = [
    seedAccess,
    seedProjects,
    seedPlans,
    seedQuota,
    seedCalendar,
    seedChat,
    seedConversations,
  ];
  let counts: SeedCounts = {};
  for (const step of steps) counts = { ...counts, ...(await step(context)) };
  return counts;
}
