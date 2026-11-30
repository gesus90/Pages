import { rm, rmdir } from "node:fs/promises";
import path from "node:path";

import { activeJobTemporaryIds } from "@/backend/agents/cli/CliPlanTemporaryDirectory";
import { planTemporaryRunId } from "@/backend/agents/PlanRunTemporaryDirectory";
import {
  DEFAULT_STORAGE_RETENTION_DAYS,
  DEFAULT_STORAGE_WARNING_BYTES,
} from "@/backend/config/PagesConfig";
import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { maintainProviderSessions } from "./ProviderSessionMaintenance";
import {
  pruneOldBrowsers,
  pruneSharedStore,
} from "./SharedEnvironmentMaintenance";
import {
  physicalStorageDirectory,
  storageBytes,
  storageEntries,
  storageMetadata,
} from "./StorageFiles";

import type { StorageMaintenanceRepository } from "@/backend/database/repositories/storage/StorageMaintenanceRepository";
import type { PagesEventPublisher } from "@/backend/service/events/PagesEventPublisher";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Default provider session and database retention window: 30 days. */
export const DEFAULT_STORAGE_RETENTION_MS =
  DEFAULT_STORAGE_RETENTION_DAYS * DAY_MS;
/** Default maximum age of orphaned temporary subdirectories before idle removal: 90 minutes. */
export const DEFAULT_TEMP_RETENTION_MS = 90 * 60 * 1000;

/** What every pass of the orphan sweep must leave alone, whatever its age. */
interface SweepContext {
  readonly cutoff: number;
  readonly activeJobIds: ReadonlySet<string>;
  /** Run, session and script identifiers of unfinished runs; a folder named after one of them stays. */
  readonly retainedIds: ReadonlySet<string>;
}

interface OrphanedTempSweepOptions extends SweepContext {
  readonly tempDirectory: string;
  readonly dataDirectory: string;
}

/** How deep below a folder the sweep looks for a retained name before it removes that folder as a whole. */
const RETAINED_SCAN_DEPTH = 3;

/** Per-run scratch of plan runs, swept as a safety net behind the cleanup after a run and before a fresh start. */
export interface RunScratchSweep {
  /** The folder that holds one scratch folder per run. */
  readonly root: string;
  /**
   * Whether the scratch of one run may go.
   * @remarks
   * Only a stored run that has ended with confirmed process end qualifies. A
   * run that is active or unknown, or resumable and not yet abandoned before
   * the given instant, keeps its scratch.
   */
  readonly isRemovable: (
    runId: string,
    abandonedBefore: number,
  ) => Promise<boolean>;
}

function decodeJobSegment(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function isRetainedName(
  name: string,
  retainedIds: ReadonlySet<string>,
): boolean {
  const decoded = decodeJobSegment(name);
  return [...retainedIds].some((id) => decoded.includes(id));
}

async function holdsRetainedFolder(
  directory: string,
  retainedIds: ReadonlySet<string>,
  depth = RETAINED_SCAN_DEPTH,
): Promise<boolean> {
  if (retainedIds.size === 0 || depth === 0) return false;
  for (const entry of await storageEntries(directory)) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (isRetainedName(entry.name, retainedIds)) return true;
    const nested = path.join(directory, entry.name);
    if (await holdsRetainedFolder(nested, retainedIds, depth - 1)) return true;
  }
  return false;
}

async function removeEmptyDirectory(directory: string): Promise<void> {
  try {
    await rmdir(directory);
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      "code" in error &&
      ["ENOENT", "ENOTEMPTY", "EEXIST", "ENOTDIR"].includes(String(error.code))
    )
      return;
    throw error;
  }
}

async function newestSubtreeMtimeMs(
  directory: string,
  initialMtimeMs: number,
): Promise<number> {
  let newest = initialMtimeMs;
  for (const entry of await storageEntries(directory)) {
    const location = path.join(directory, entry.name);
    const metadata = await storageMetadata(location);
    if (!metadata) continue;
    if (metadata.mtimeMs > newest) newest = metadata.mtimeMs;
    if (metadata.isDirectory() && !metadata.isSymbolicLink()) {
      const childNewest = await newestSubtreeMtimeMs(
        location,
        metadata.mtimeMs,
      );
      if (childNewest > newest) newest = childNewest;
    }
  }
  return newest;
}

async function pruneOrphanedSubdirectory(
  directory: string,
  directoryMtimeMs: number,
  context: SweepContext,
): Promise<void> {
  if (isRetainedName(path.basename(directory), context.retainedIds)) return;
  const newest = await newestSubtreeMtimeMs(directory, directoryMtimeMs);
  // A folder of an unfinished run below an old one keeps the old one standing.
  if (
    newest < context.cutoff &&
    !(await holdsRetainedFolder(directory, context.retainedIds))
  ) {
    await rm(directory, { recursive: true, force: true });
    return;
  }
  for (const entry of await storageEntries(directory)) {
    const location = path.join(directory, entry.name);
    const metadata = await storageMetadata(location);
    if (!metadata || metadata.isSymbolicLink() || !metadata.isDirectory())
      continue;
    await pruneOrphanedSubdirectory(location, metadata.mtimeMs, context);
  }
}

async function pruneJobTemporarySubdirectories(
  jobsRoot: string,
  jobsMtimeMs: number,
  context: SweepContext,
): Promise<void> {
  for (const entry of await storageEntries(jobsRoot)) {
    const location = path.join(jobsRoot, entry.name);
    const metadata = await storageMetadata(location);
    if (!metadata || metadata.isSymbolicLink() || !metadata.isDirectory())
      continue;
    if (context.activeJobIds.has(decodeJobSegment(entry.name))) continue;
    if (isRetainedName(entry.name, context.retainedIds)) continue;
    const newest = await newestSubtreeMtimeMs(location, metadata.mtimeMs);
    if (newest < context.cutoff)
      await rm(location, { recursive: true, force: true });
  }
  if (jobsMtimeMs < context.cutoff) await removeEmptyDirectory(jobsRoot);
}

async function pruneTemporaryRoot(
  root: string,
  context: SweepContext,
): Promise<void> {
  const rootMetadata = await storageMetadata(root);
  if (
    !rootMetadata ||
    rootMetadata.isSymbolicLink() ||
    !rootMetadata.isDirectory()
  )
    return;
  for (const entry of await storageEntries(root)) {
    const location = path.join(root, entry.name);
    const metadata = await storageMetadata(location);
    if (!metadata || metadata.isSymbolicLink() || !metadata.isDirectory())
      continue;
    if (entry.name === "jobs") {
      await pruneJobTemporarySubdirectories(
        location,
        metadata.mtimeMs,
        context,
      );
      continue;
    }
    await pruneOrphanedSubdirectory(location, metadata.mtimeMs, context);
  }
}

async function pruneOrphanedTemporaryDirectories(
  options: OrphanedTempSweepOptions,
): Promise<void> {
  const { tempDirectory, dataDirectory, ...context } = options;
  await pruneTemporaryRoot(tempDirectory, context);
  const agents = await physicalStorageDirectory(dataDirectory, "agents");
  if (!agents) return;
  for (const connection of await storageEntries(agents)) {
    if (!connection.isDirectory() || connection.isSymbolicLink()) continue;
    const connectionTemp = await physicalStorageDirectory(
      path.join(agents, connection.name),
      "home/.pages/tmp",
    );
    if (connectionTemp) await pruneTemporaryRoot(connectionTemp, context);
  }
}

/**
 * Removes idle scratch folders of ended runs the plan service could not clean itself.
 * @remarks
 * Foreign entries (links, files, names Pages never wrote) and recent folders,
 * such as that of a start admitted a moment ago, are never touched; the
 * run's own record decides about the rest.
 */
async function pruneRunScratch(
  sweep: RunScratchSweep,
  cutoff: number,
  abandonedBefore: number,
): Promise<void> {
  const rootMetadata = await storageMetadata(sweep.root);
  if (
    !rootMetadata ||
    rootMetadata.isSymbolicLink() ||
    !rootMetadata.isDirectory()
  )
    return;
  for (const entry of await storageEntries(sweep.root)) {
    const location = path.join(sweep.root, entry.name);
    const metadata = await storageMetadata(location);
    if (!metadata || metadata.isSymbolicLink() || !metadata.isDirectory())
      continue;
    const runId = planTemporaryRunId(entry.name);
    if (runId === null) continue;
    const newest = await newestSubtreeMtimeMs(location, metadata.mtimeMs);
    if (newest >= cutoff) continue;
    if (await isRemovableRun(sweep, runId, abandonedBefore))
      await rm(location, { recursive: true, force: true });
  }
}

/** One unreadable run record keeps its own scratch but never stops the sweep of the others. */
async function isRemovableRun(
  sweep: RunScratchSweep,
  runId: string,
  abandonedBefore: number,
): Promise<boolean> {
  try {
    return await sweep.isRemovable(runId, abandonedBefore);
  } catch (error: unknown) {
    logCaughtError("StorageMaintenance", error);
    return false;
  }
}

/** Runtime boundaries of the periodic storage sweep. */
export interface StorageMaintenanceOptions {
  readonly dataDirectory: string;
  readonly pagesDirectory: string;
  readonly repository: Pick<
    StorageMaintenanceRepository,
    "whileIdle" | "daily" | "claimMeasurement" | "warning"
  >;
  readonly events: Pick<PagesEventPublisher, "publish">;
  readonly readWarningBytes: () => Promise<number | undefined>;
  /** Optional dynamic retention period in days from instance configuration. */
  readonly readRetentionDays?: () => Promise<number | undefined>;
  /** Optional retention window in milliseconds; overridden by `readRetentionDays` when set. */
  readonly retentionMs?: number;
  /** Optional orphan temporary directory age threshold in milliseconds; defaults to 90 minutes. */
  readonly tempRetentionMs?: number;
  /** Optional instance temporary root; defaults to `<pagesDirectory>/tmp`. */
  readonly tempDirectory?: string;
  /** Active job identifiers whose directories under `jobs/` must stay intact even over the age threshold. */
  readonly activeJobIds?: () => ReadonlySet<string>;
  /** Run, session and script identifiers of unfinished runs; any temporary folder named after one stays, even over the age threshold. */
  readonly retainedIds?: () => Promise<ReadonlySet<string>>;
  /** Optional safety net for the per-run scratch of plan runs; absent leaves that folder alone. */
  readonly runScratch?: RunScratchSweep;
}

/** Reclaims bounded native-agent storage and reports excessive instance growth. */
export class StorageMaintenance {
  private readonly options: StorageMaintenanceOptions;
  private isRunning = false;

  public constructor(options: StorageMaintenanceOptions) {
    this.options = options;
  }

  /** Sweeps at startup and each maintenance tick; overlapping ticks never duplicate a scan. */
  public async run(now = Date.now()): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      const { repository, dataDirectory, pagesDirectory } = this.options;
      const retentionMs = await this.resolveRetentionMs();
      const tempRetentionMs = this.resolveTempRetentionMs();
      const tempDirectory =
        this.options.tempDirectory ?? path.join(pagesDirectory, "tmp");
      await this.attempt(() =>
        repository.whileIdle(async () => {
          const activeJobIds =
            this.options.activeJobIds?.() ?? activeJobTemporaryIds();
          await this.attempt(() =>
            maintainProviderSessions(dataDirectory, now - retentionMs),
          );
          await this.attempt(async () => {
            // Unreadable run facts must not turn into a sweep that ignores them.
            const retainedIds =
              (await this.options.retainedIds?.()) ?? new Set<string>();
            await pruneOrphanedTemporaryDirectories({
              tempDirectory,
              dataDirectory,
              cutoff: now - tempRetentionMs,
              activeJobIds,
              retainedIds,
            });
          });
          const { runScratch } = this.options;
          if (runScratch)
            await this.attempt(() =>
              pruneRunScratch(
                runScratch,
                now - tempRetentionMs,
                now - retentionMs,
              ),
            );
        }),
      );
      await this.attempt(() =>
        repository.daily(now, async () => {
          const shared = path.join(dataDirectory, "shared-env");
          await this.attempt(() => pruneSharedStore(shared));
          await this.attempt(() => pruneOldBrowsers(shared, now - retentionMs));
        }),
      );
      await this.attempt(() => this.measure(now));
    } finally {
      this.isRunning = false;
    }
  }

  private async resolveRetentionMs(): Promise<number> {
    const fallback = this.isPositiveDuration(this.options.retentionMs)
      ? this.options.retentionMs
      : DEFAULT_STORAGE_RETENTION_MS;
    if (!this.options.readRetentionDays) return fallback;
    try {
      const days = await this.options.readRetentionDays();
      if (days !== undefined && Number.isInteger(days) && days > 0)
        return days * DAY_MS;
    } catch (error: unknown) {
      logCaughtError("StorageMaintenance", error);
    }
    return fallback;
  }

  private resolveTempRetentionMs(): number {
    return this.isPositiveDuration(this.options.tempRetentionMs)
      ? this.options.tempRetentionMs
      : DEFAULT_TEMP_RETENTION_MS;
  }

  private isPositiveDuration(value: number | undefined): value is number {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
  }

  private async measure(now: number): Promise<void> {
    const {
      repository,
      dataDirectory,
      pagesDirectory,
      events,
      readWarningBytes,
    } = this.options;
    if (!(await repository.claimMeasurement(now))) return;
    const limitBytes =
      (await readWarningBytes()) ?? DEFAULT_STORAGE_WARNING_BYTES;
    const totalBytes = await storageBytes(pagesDirectory);
    if (totalBytes <= limitBytes) return;
    const directories: { name: string; bytes: number }[] = [];
    for (const entry of await storageEntries(dataDirectory)) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      directories.push({
        name: entry.name,
        bytes: await storageBytes(path.join(dataDirectory, entry.name)),
      });
    }
    const largest = directories
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, 5);
    logEvent({
      level: "warn",
      event: "storage.limit_exceeded",
      component: "StorageMaintenance",
      message: `Pages storage uses ${totalBytes} bytes (limit ${limitBytes}); largest data folders: ${largest.map((entry) => `${JSON.stringify(entry.name)}: ${entry.bytes} bytes`).join(", ")}`,
      metadata: { bytes: totalBytes },
    });
    const event = await repository.warning(now, {
      totalBytes,
      limitBytes,
      largestDirectoryBytes: largest.map((entry) => entry.bytes),
    });
    if (event) events.publish(event);
  }

  private async attempt(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error: unknown) {
      logCaughtError("StorageMaintenance", error);
    }
  }
}
