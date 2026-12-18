import path from "node:path";
import { Readable } from "node:stream";

import { WikiFileStore } from "../../../backend/storage/WikiFileStore";

import type { Database } from "../../../backend/database/Database";

/** The one moment all relative times of the seed refer to. */
export class SeedClock {
  private readonly reference: Date;

  public constructor(reference: Date) {
    this.reference = reference;
  }

  /** The reference time as stored text (`YYYY-MM-DDTHH:MM:SS.sssZ`). */
  public now(): string {
    return this.reference.toISOString();
  }

  /**
   * A time relative to the reference time.
   * @param minutes - Minutes after (positive) or before (negative) it.
   * @returns The time as stored text.
   */
  public afterMinutes(minutes: number): string {
    return new Date(this.reference.getTime() + minutes * 60_000).toISOString();
  }

  /**
   * A time relative to the reference time in the form the database writes
   * itself (`YYYY-MM-DD HH:MM:SS`, UTC), for columns that sort as text
   * against times Pages writes later.
   * @param minutes - Minutes after (positive) or before (negative) it.
   * @returns The time as stored text.
   */
  public storedAfterMinutes(minutes: number): string {
    return this.afterMinutes(minutes).replace("T", " ").slice(0, 19);
  }

  /**
   * A time relative to the reference time, in days.
   * @param days - Days after (positive) or before (negative) it.
   * @returns The time as stored text.
   */
  public afterDays(days: number): string {
    return this.afterMinutes(days * 1440);
  }
}

/** What every seed module needs. */
export interface SeedContext {
  readonly database: Database;
  /** The data directory of the instance, where stored files go. */
  readonly dataDirectory: string;
  /**
   * A directory for the plan workspace. It lies outside the instance folders,
   * because Pages refuses a workspace that holds its own data.
   */
  readonly workspaceDirectory: string;
  readonly clock: SeedClock;
  /** Password hashes by username. */
  readonly passwordHashes: ReadonlyMap<string, string>;
}

/** How many rows of each kind a seed module wrote. */
export type SeedCounts = Readonly<Record<string, number>>;

/** A file the seed stored below the data directory. */
export interface SeededFile {
  readonly storageName: string;
  readonly size: number;
  readonly checksum: string;
}

/**
 * Stores bytes as the application stores an attachment.
 * @param dataDirectory - The data directory of the instance.
 * @param folder - The attachment folder, such as `chat-attachments`.
 * @param bytes - The content.
 * @returns The server-chosen name, size and checksum.
 */
export async function storeSeedFile(
  dataDirectory: string,
  folder: string,
  bytes: Buffer,
): Promise<SeededFile> {
  const store = new WikiFileStore(path.join(dataDirectory, folder));
  return store.write(Readable.from([bytes]), {
    absoluteLimit: bytes.length,
    limitFor: () => bytes.length,
  });
}
