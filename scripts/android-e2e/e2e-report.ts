import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import {
  redactLogText,
  registerLogSecret,
} from "../../backend/logging/LogRedaction";

import type { E2eEndpoints } from "./e2e-instance-config";
import type {
  E2eCommitFacts,
  E2eCredential,
  E2eRunPaths,
  E2eRunState,
} from "./e2e-run-directory";

/** One check of the readiness probe. */
export interface ProbeStep {
  readonly name: string;
  readonly isOk: boolean;
  readonly detail: string;
}

/** What the seed wrote, as counts a harness can compare. */
export type SeedSummary = Readonly<Record<string, number>>;

/** A cleaned copy of one log. */
export interface CleanedLog {
  readonly name: string;
  readonly file: string;
  readonly lines: number;
}

/** What the end of a run did. */
export interface CleanupFacts {
  readonly postgresStopped: boolean;
  readonly remainingProcessIds: readonly number[];
  readonly runDirectoryRemoved: boolean;
  readonly problems: readonly string[];
}

/** The report of one run. It never holds a password, token or database address. */
export interface E2eReport {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly generatedAt: string;
  readonly startedAt: string;
  readonly readyAt: string | null;
  readonly stoppedAt: string | null;
  readonly commit: E2eCommitFacts | null;
  readonly node: string;
  readonly postgres: string | null;
  readonly listenAddress: string;
  readonly endpoints: E2eEndpoints | null;
  readonly accounts: readonly Pick<
    E2eCredential,
    "username" | "displayName" | "purpose"
  >[];
  readonly simulation: Readonly<Record<string, string>>;
  readonly seed: SeedSummary;
  readonly probe: readonly ProbeStep[];
  readonly processes: readonly { name: string; pid: number }[];
  readonly logs: readonly CleanedLog[];
  readonly cleanup: CleanupFacts | null;
}

const REPORT_FILE = "report.json";
const SUMMARY_FILE = "report.md";
const LOG_DIRECTORY = "logs";

/** The places a log may betray: where the run lives and who runs it. */
function pathReplacements(paths: E2eRunPaths): readonly [string, string][] {
  return [
    [paths.directory, "<run>"],
    [os.homedir(), "<home>"],
  ];
}

/**
 * Cleans one line of a log.
 * @param line - The line.
 * @param replacements - Paths to name instead of showing.
 * @returns The line without secrets, tokens and private paths.
 * @remarks
 * Uses the redaction of the Pages logger (passwords, tokens, cookies,
 * authorization values, database addresses and every registered secret) and
 * then replaces the run directory and the home directory.
 */
export function cleanLogLine(
  line: string,
  replacements: readonly (readonly [string, string])[],
): string {
  let cleaned = redactLogText(line);
  for (const [from, to] of replacements)
    if (from !== "") cleaned = cleaned.replaceAll(from, to);
  return cleaned;
}

/**
 * Registers the secrets of a run, so no log shows them.
 * @param secrets - Passwords and the database address.
 */
export function registerRunSecrets(secrets: readonly string[]): void {
  for (const secret of secrets) registerLogSecret(secret);
}

async function cleanLogFile(
  source: string,
  target: string,
  replacements: readonly (readonly [string, string])[],
): Promise<number> {
  await mkdir(path.dirname(target), { recursive: true });
  const output = createWriteStream(target, { mode: 0o600 });
  let lines = 0;
  const reader = createInterface({
    input: createReadStream(source),
    crlfDelay: Infinity,
  });
  for await (const line of reader) {
    output.write(`${cleanLogLine(line, replacements)}\n`);
    lines += 1;
  }
  await new Promise<void>((resolve, reject) => {
    output.once("error", reject);
    output.end(resolve);
  });
  return lines;
}

async function listFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    () => [],
  );
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
    }),
  );
  return nested.flat();
}

/** A log of the run: a file below the run directory and its name in the report. */
interface LogSource {
  readonly name: string;
  readonly file: string;
}

async function logSources(paths: E2eRunPaths): Promise<LogSource[]> {
  const instanceLogs = path.join(path.dirname(paths.configFile), "log");
  const postgresLogs = (await listFiles(paths.postgresRoot)).filter(
    (file) => path.basename(file) === "server.log",
  );
  const files = [
    ...(await listFiles(paths.logDirectory)),
    ...(await listFiles(instanceLogs)),
    ...postgresLogs,
  ];
  return files
    .filter((file) => !file.endsWith(".lock"))
    .map((file) => ({
      file,
      name: path.relative(paths.directory, file).replaceAll(path.sep, "/"),
    }));
}

/**
 * Writes cleaned copies of every log of the run.
 * @param paths - The run.
 * @param reportDirectory - The report directory.
 * @returns The copies.
 */
export async function writeCleanedLogs(
  paths: E2eRunPaths,
  reportDirectory: string,
): Promise<readonly CleanedLog[]> {
  const replacements = pathReplacements(paths);
  const cleaned: CleanedLog[] = [];
  for (const source of await logSources(paths)) {
    const target = path.join(
      reportDirectory,
      LOG_DIRECTORY,
      source.name.replaceAll("/", "__"),
    );
    if ((await stat(source.file)).size === 0) continue;
    cleaned.push({
      name: source.name,
      file: path.relative(reportDirectory, target),
      lines: await cleanLogFile(source.file, target, replacements),
    });
  }
  return cleaned;
}

/**
 * Describes what the report holds in a few lines for a person.
 * @param report - The report.
 * @returns Markdown.
 */
export function describeReport(report: E2eReport): string {
  const failed = report.probe.filter((step) => !step.isOk);
  const lines = [
    `# Android E2E instance ${report.runId}`,
    "",
    `- Pages commit: \`${report.commit?.sha ?? "unknown"}\` (${report.commit?.subject ?? ""})`,
    `- Commit is HEAD of the starting checkout: ${String(report.commit?.isHead ?? false)}; checkout had uncommitted changes: ${String(report.commit?.isLauncherDirty ?? false)}`,
    `- Build: ${report.commit?.buildOrigin ?? "unknown"}`,
    `- Node ${report.node}; ${report.postgres ?? "PostgreSQL unknown"}`,
    `- Started ${report.startedAt}; ready ${report.readyAt ?? "never"}; stopped ${report.stoppedAt ?? "still running"}`,
    `- Mobile WebSocket: \`${report.endpoints?.mobileSocket ?? "-"}\``,
    `- Files and app through the entrance: \`${report.endpoints?.ingress ?? "-"}\``,
    "",
    "## Accounts (passwords: `pnpm run android-e2e credentials`)",
    ...report.accounts.map(
      (account) =>
        `- \`${account.username}\` (${account.displayName}): ${account.purpose}`,
    ),
    "",
    "## Simulated providers",
    ...Object.entries(report.simulation).map(
      ([name, value]) => `- \`${name}=${value}\``,
    ),
    "",
    "## Seed",
    ...Object.entries(report.seed).map(
      ([name, count]) => `- ${name}: ${String(count)}`,
    ),
    "",
    `## Readiness probe (${String(report.probe.length - failed.length)} of ${String(report.probe.length)} passed)`,
    ...report.probe.map(
      (step) =>
        `- ${step.isOk ? "ok" : "FAILED"} \`${step.name}\`: ${step.detail}`,
    ),
    "",
    "## Cleaned logs",
    ...report.logs.map(
      (log) =>
        `- \`${log.file}\` (${String(log.lines)} lines, from ${log.name})`,
    ),
    "",
    "## Cleanup",
    ...describeCleanup(report.cleanup),
    "",
  ];
  return lines.join("\n");
}

function describeCleanup(cleanup: CleanupFacts | null): string[] {
  if (cleanup === null) return ["- not yet (the instance is still running)"];
  return [
    `- PostgreSQL stopped: ${String(cleanup.postgresStopped)}`,
    `- Processes still naming the run directory: ${cleanup.remainingProcessIds.length === 0 ? "none" : cleanup.remainingProcessIds.join(", ")}`,
    `- Run directory removed: ${String(cleanup.runDirectoryRemoved)}`,
    ...cleanup.problems.map((problem) => `- problem: ${problem}`),
  ];
}

/**
 * Writes `report.json` and `report.md`.
 * @param reportDirectory - The report directory.
 * @param report - The report.
 */
export async function writeReportFiles(
  reportDirectory: string,
  report: E2eReport,
): Promise<void> {
  await mkdir(reportDirectory, { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(reportDirectory, REPORT_FILE),
    `${JSON.stringify(report, null, 2)}\n`,
    { mode: 0o600 },
  );
  await writeFile(
    path.join(reportDirectory, SUMMARY_FILE),
    describeReport(report),
    { mode: 0o600 },
  );
}

/**
 * Starts a report from the state of a run.
 * @param state - The state.
 * @returns The facts every report shares; the caller adds the rest.
 */
export function reportBase(
  state: E2eRunState,
): Pick<
  E2eReport,
  | "schemaVersion"
  | "runId"
  | "startedAt"
  | "readyAt"
  | "commit"
  | "node"
  | "listenAddress"
  | "processes"
> {
  return {
    schemaVersion: 1,
    runId: state.runId,
    startedAt: state.startedAt,
    readyAt: state.readyAt,
    commit: state.commit,
    node: process.version,
    listenAddress: state.listenAddress,
    processes: state.processes,
  };
}
