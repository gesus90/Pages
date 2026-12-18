import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import path from "node:path";

import { Database } from "../../backend/database/Database";
import { IntegrationCluster } from "../postgres-integration/integration-cluster";
import { readMigrations } from "../read-database-migrations";

import {
  e2eEndpoints,
  instanceEnvironment,
  PROVIDER_SIMULATION,
  writeInstanceConfig,
} from "./e2e-instance-config";
import {
  InstanceProcess,
  pickFreePorts,
  processesOfInstance,
  waitForHealth,
} from "./e2e-instance-processes";
import { probeInstance } from "./e2e-mobile-probe";
import { startSeedRuns } from "./e2e-seed-runs";
import {
  registerRunSecrets,
  reportBase,
  writeCleanedLogs,
  writeReportFiles,
} from "./e2e-report";
import {
  createRunDirectory,
  e2eRoots,
  newRunId,
  removeRunDirectory,
  writeCredentials,
  writeRunState,
} from "./e2e-run-directory";
import {
  ensureBuild,
  requireSameMigrations,
  resolveCommit,
} from "./e2e-source-build";
import { E2E_ACCOUNTS } from "./seed/e2e-fixtures";
import { seedE2eData } from "./seed/e2e-seed";

import type { E2eEndpoints } from "./e2e-instance-config";
import type { InstanceProcessOptions } from "./e2e-instance-processes";
import type { E2eOptions } from "./e2e-options";
import type { PreparedBuild, ResolvedCommit } from "./e2e-source-build";
import type {
  CleanupFacts,
  E2eReport,
  ProbeStep,
  SeedSummary,
} from "./e2e-report";
import type {
  E2eCredential,
  E2eRunPaths,
  E2eRunState,
} from "./e2e-run-directory";

const DATABASE_NAME = "pages_android_e2e";
const API_START_TIMEOUT_MS = 120_000;
const INGRESS_START_TIMEOUT_MS = 30_000;
const PASSWORD_BYTES = 12;

/** The code an instance runs: its commit and its build. */
export interface PreparedSource {
  readonly commit: ResolvedCommit;
  readonly build: PreparedBuild;
}

/** What the tool starts: the repository it runs in and what the command line asked for. */
export interface E2eStartInput {
  readonly options: E2eOptions;
  readonly repositoryRoot: string;
  /**
   * Prepares the code of the instance in a run whose directories exist; by
   * default the commit of the command line is built from the repository.
   */
  readonly prepareSource?: (paths: E2eRunPaths) => Promise<PreparedSource>;
}

/** How the API process is started, kept to start it again on its port. */
interface ApiLaunch {
  readonly url: string;
  readonly options: InstanceProcessOptions;
}

function commitSource(
  input: E2eStartInput,
): (paths: E2eRunPaths) => Promise<PreparedSource> {
  return async () => {
    const commit = await resolveCommit(
      input.repositoryRoot,
      input.options.commit,
    );
    await requireSameMigrations(input.repositoryRoot, commit.sha);
    const build = await ensureBuild(
      input.repositoryRoot,
      e2eRoots(input.options.workDirectory).builds,
      { sha: commit.sha, isRebuild: input.options.isRebuild },
    );
    return { commit, build };
  };
}

function newCredentials(): E2eCredential[] {
  return Object.values(E2E_ACCOUNTS).map((account) => ({
    username: account.username,
    displayName: account.displayName,
    purpose: account.purpose,
    password: randomBytes(PASSWORD_BYTES).toString("base64url"),
  }));
}

/**
 * The owner of one isolated instance.
 * @remarks
 * One process owns everything the run starts: the PostgreSQL server (which
 * stops when this process disappears), the API and the entrance. `stop`
 * ends them in reverse order, keeps only the report and the cleaned logs and
 * removes the run directory, so a run leaves nothing behind, whether it ends
 * normally, fails while starting or is interrupted.
 */
export class E2eRun {
  private readonly paths: E2eRunPaths;
  private credentials: readonly E2eCredential[];
  private readonly suite: string | null;
  private readonly reportDirectory: string;
  private readonly startedAt = new Date();
  private readonly processes: InstanceProcess[] = [];
  private cluster: IntegrationCluster | null = null;
  private state: E2eRunState;
  private endpoints: E2eEndpoints | null = null;
  private seed: SeedSummary = {};
  private probe: readonly ProbeStep[] = [];
  private postgresVersion: string | null = null;
  private stopping: Promise<number> | null = null;
  private isInterrupted = false;
  private isRestarting = false;
  private controlDatabase: Database | null = null;
  private apiLaunch: ApiLaunch | null = null;
  private reportEnd: (name: string) => void = () => undefined;
  private readonly unexpectedEnd = new Promise<string>((resolve) => {
    this.reportEnd = resolve;
  });

  private constructor(paths: E2eRunPaths, runId: string, input: E2eStartInput) {
    this.paths = paths;
    this.credentials = newCredentials();
    this.suite = input.options.suite;
    this.reportDirectory =
      input.options.outputDirectory === null
        ? path.join(e2eRoots(input.options.workDirectory).reports, runId)
        : path.resolve(input.options.outputDirectory);
    this.state = {
      schemaVersion: 1,
      runId,
      phase: "preparing",
      ownerPid: process.pid,
      startedAt: this.startedAt.toISOString(),
      readyAt: null,
      failure: null,
      listenAddress: input.options.listenAddress,
      commit: null,
      ports: null,
      processes: [],
      reportDirectory: this.reportDirectory,
    };
  }

  /**
   * Creates the private directories of a run; nothing is started yet.
   * @param input - The command line and the repository to take the commit from.
   * @returns The run, which owes a {@link stop} from now on.
   * @throws When the listen address is no IP address.
   */
  public static async create(input: E2eStartInput): Promise<E2eRun> {
    if (isIP(input.options.listenAddress) === 0)
      throw new Error("--listen-address needs an IP address.");
    const runId = newRunId();
    const roots = e2eRoots(input.options.workDirectory);
    return new E2eRun(await createRunDirectory(roots, runId), runId, input);
  }

  /**
   * Builds, seeds and starts the instance and waits until it is ready.
   * @param input - The command line and the repository to take the commit from.
   * @throws When a step fails or {@link interrupt} was called; the run is
   * cleaned up first and its report names the reason.
   */
  public async start(input: E2eStartInput): Promise<void> {
    try {
      await this.bringUp(input);
    } catch (error: unknown) {
      await this.fail(error);
      throw error;
    }
  }

  /** Asks a start in progress to stop at its next step. */
  public interrupt(): void {
    this.isInterrupted = true;
  }

  /** The directories of this run. */
  public get runPaths(): E2eRunPaths {
    return this.paths;
  }

  /** Where the report is written. */
  public get reportPath(): string {
    return this.reportDirectory;
  }

  /** The addresses of the ready instance, or `null` before it is ready. */
  public get readyEndpoints(): E2eEndpoints | null {
    return this.endpoints;
  }

  /** The state as it is stored for the other commands. */
  public get currentState(): E2eRunState {
    return this.state;
  }

  /** The accounts with their passwords, for the owner's own output only. */
  public get accounts(): readonly E2eCredential[] {
    return this.credentials;
  }

  /** Whether the run is being stopped or already stopped. */
  public get isStopping(): boolean {
    return this.stopping !== null;
  }

  /** The connection of the owner to the database of the ready instance. */
  public get database(): Database | null {
    return this.controlDatabase;
  }

  /**
   * Stores the new password of an account after it changed in Pages.
   * @param username - The account.
   * @param password - Its new password; it joins the secrets the logs hide.
   */
  public async replacePassword(
    username: string,
    password: string,
  ): Promise<void> {
    registerRunSecrets([password]);
    this.credentials = this.credentials.map((entry) =>
      entry.username === username ? { ...entry, password } : entry,
    );
    await writeCredentials(this.paths, this.credentials);
  }

  /**
   * Resolves with the name of the API or the entrance when it ended on its
   * own; a stop and a restart of the API do not count.
   */
  public whenInstanceEnds(): Promise<string> {
    return this.unexpectedEnd;
  }

  /**
   * Stops the API and starts it again on the same port; the Mobile WebSocket
   * goes down with it and answers again when the API is healthy.
   * @throws When the instance never started, is stopping or the API does not
   * become healthy again.
   */
  public async restartApi(): Promise<void> {
    const launch = this.apiLaunch;
    if (launch === null || this.stopping !== null)
      throw new Error("The instance does not run.");
    this.isRestarting = true;
    try {
      const index = this.processes.findIndex((entry) => entry.name === "api");
      const current = this.processes[index];
      if (current === undefined) throw new Error("The API does not run.");
      await current.stop();
      const apiProcess = this.launch("api", launch.options);
      this.processes[index] = apiProcess;
      await waitForHealth(launch.url, apiProcess, API_START_TIMEOUT_MS);
      await this.update({});
    } finally {
      this.isRestarting = false;
    }
  }

  /**
   * Ends the instance and cleans up.
   * @returns `0` when everything was removed, `2` when something remained or the run had failed.
   * @remarks
   * Safe to call again and from a signal handler: every call returns the same
   * result of the one cleanup.
   */
  public stop(): Promise<number> {
    this.stopping ??= this.shutDown();
    return this.stopping;
  }

  private async bringUp(input: E2eStartInput): Promise<void> {
    registerRunSecrets(this.credentials.map((entry) => entry.password));
    await writeCredentials(this.paths, this.credentials);
    await this.update({ phase: "building" });
    const prepare = input.prepareSource ?? commitSource(input);
    const { commit, build } = await prepare(this.paths);
    await this.update({
      commit: {
        ...commit,
        buildOrigin: build.origin,
        buildDirectory: build.directory,
      },
    });
    const databaseUrl = await this.startDatabase();
    await this.seedDatabase(databaseUrl);
    await this.startInstance(input, build.directory, databaseUrl);
    this.controlDatabase = await Database.connect(databaseUrl);
    await this.verifyReady(this.controlDatabase);
  }

  private launch(
    name: string,
    options: InstanceProcessOptions,
  ): InstanceProcess {
    const instanceProcess = InstanceProcess.start(
      name,
      process.execPath,
      options,
    );
    void instanceProcess.whenEnded().then(() => {
      if (!this.isRestarting && this.stopping === null) this.reportEnd(name);
    });
    return instanceProcess;
  }

  private async startDatabase(): Promise<string> {
    await this.update({ phase: "database" });
    this.cluster = await IntegrationCluster.prepare(this.paths.postgresRoot);
    await this.cluster.start();
    this.postgresVersion = (await this.cluster.serverVersion()).text;
    const url = await this.cluster.createDatabase(DATABASE_NAME);
    registerRunSecrets([url, new URL(url).password]);
    return url;
  }

  private async seedDatabase(databaseUrl: string): Promise<void> {
    await this.update({ phase: "seeding" });
    const database = await Database.connect(
      databaseUrl,
      this.paths.dataDirectory,
    );
    try {
      await database.migrate(await readMigrations("postgres/migrations"));
      this.seed = await seedE2eData({
        database,
        dataDirectory: this.paths.dataDirectory,
        workspaceDirectory: path.join(this.paths.directory, "workspace"),
        passwords: new Map(
          this.credentials.map((entry) => [entry.username, entry.password]),
        ),
        // Times are relative to the moment of seeding: the stored quota
        // reading shows its forecast for 30 minutes after it.
        reference: new Date(),
      });
    } finally {
      await database.close();
    }
  }

  private async startInstance(
    input: E2eStartInput,
    buildDirectory: string,
    databaseUrl: string,
  ): Promise<void> {
    await this.update({ phase: "starting" });
    const [api, mobile, ingress] = await pickFreePorts(3);
    if (api === undefined || mobile === undefined || ingress === undefined)
      throw new Error("No free ports.");
    const ports = { api, mobile, ingress };
    const listenAddress = this.state.listenAddress;
    await writeInstanceConfig(
      this.paths,
      { listenAddress, ports },
      databaseUrl,
    );
    const endpoints = e2eEndpoints(listenAddress, ports);
    const common = {
      workingDirectory: buildDirectory,
      environment: instanceEnvironment(this.paths, input.options.logLevel),
    };
    this.apiLaunch = {
      url: `${endpoints.api}/health`,
      options: {
        ...common,
        parameters: [
          "--max-old-space-size=1024",
          "server.mjs",
          "--config",
          this.paths.configFile,
        ],
        logFile: path.join(this.paths.logDirectory, "api.log"),
      },
    };
    const apiProcess = this.launch("api", this.apiLaunch.options);
    this.processes.push(apiProcess);
    await waitForHealth(this.apiLaunch.url, apiProcess, API_START_TIMEOUT_MS);
    const ingressProcess = this.launch("ingress", {
      ...common,
      parameters: [
        "--max-old-space-size=256",
        "pages-ingress.mjs",
        "--config",
        this.paths.configFile,
        "--listen",
        `${listenAddress}:${String(ports.ingress)}`,
        "--backend",
        endpoints.api,
        "--mobile-files",
        endpoints.mobileGateway,
      ],
      logFile: path.join(this.paths.logDirectory, "ingress.log"),
    });
    this.processes.push(ingressProcess);
    await waitForHealth(
      `${endpoints.ingress}/health`,
      ingressProcess,
      INGRESS_START_TIMEOUT_MS,
    );
    this.endpoints = endpoints;
    await this.update({ ports });
  }

  private async verifyReady(database: Database): Promise<void> {
    if (this.endpoints === null)
      throw new Error("The instance has no addresses.");
    const runs = await startSeedRuns({
      endpoints: this.endpoints,
      credentials: this.credentials,
      database,
      suite: this.suite,
    });
    this.probe = [
      ...(await probeInstance(this.endpoints, this.credentials, {
        isCurrentCommit: this.state.commit?.isHead ?? false,
      })),
      ...runs,
    ];
    const failed = this.probe.filter((step) => !step.isOk);
    if (failed.length > 0)
      throw new Error(
        `The readiness probe failed: ${failed.map((step) => step.name).join(", ")}.`,
      );
    await this.update({ phase: "ready", readyAt: new Date().toISOString() });
  }

  private async update(patch: Partial<E2eRunState>): Promise<void> {
    if (this.isInterrupted) throw new Error("The run was interrupted.");
    this.state = {
      ...this.state,
      ...patch,
      processes: this.processes.flatMap((instanceProcess) =>
        instanceProcess.pid === null
          ? []
          : [{ name: instanceProcess.name, pid: instanceProcess.pid }],
      ),
    };
    await writeRunState(this.paths, this.state);
  }

  private async fail(error: unknown): Promise<void> {
    const failure =
      error instanceof Error ? error.message : "The start failed.";
    this.state = { ...this.state, phase: "failed", failure };
    this.stopping ??= this.shutDown();
    await this.stopping;
  }

  private async shutDown(): Promise<number> {
    const problems: string[] = [];
    this.state = {
      ...this.state,
      phase: this.state.phase === "failed" ? "failed" : "stopping",
    };
    await writeRunState(this.paths, this.state).catch(() => undefined);
    await this.controlDatabase?.close().catch((error: unknown) => {
      problems.push(`control database: ${describe(error)}`);
    });
    for (const instanceProcess of [...this.processes].reverse())
      await instanceProcess.stop().catch((error: unknown) => {
        problems.push(`${instanceProcess.name}: ${describe(error)}`);
      });
    const isDatabaseStopped = await this.stopDatabase(problems);
    const remaining = await processesOfInstance(this.paths).catch(() => []);
    if (remaining.length > 0)
      problems.push(`Processes remain: ${remaining.join(", ")}.`);
    const report = await this.writeReport({
      postgresStopped: isDatabaseStopped,
      remainingProcessIds: remaining,
      runDirectoryRemoved: false,
      problems,
    });
    await removeRunDirectory(this.paths);
    const isClean = problems.length === 0 && this.state.failure === null;
    console.info(
      `[android-e2e] Run ${this.state.runId} ${isClean ? "ended cleanly" : "ended with problems"}; report: ${report}`,
    );
    return isClean ? 0 : 2;
  }

  private async stopDatabase(problems: string[]): Promise<boolean> {
    if (this.cluster === null) return true;
    try {
      await this.cluster.remove(
        path.join(this.paths.logDirectory, "postgres.log"),
      );
      return true;
    } catch (error: unknown) {
      problems.push(`PostgreSQL: ${describe(error)}`);
      return false;
    }
  }

  private async writeReport(cleanup: CleanupFacts): Promise<string> {
    const logs = await writeCleanedLogs(this.paths, this.reportDirectory);
    const report: E2eReport = {
      ...reportBase(this.state),
      generatedAt: new Date().toISOString(),
      stoppedAt: new Date().toISOString(),
      postgres: this.postgresVersion,
      endpoints: this.endpoints,
      accounts: this.credentials.map(({ username, displayName, purpose }) => ({
        username,
        displayName,
        purpose,
      })),
      simulation: PROVIDER_SIMULATION,
      seed: this.seed,
      probe: this.probe,
      logs,
      cleanup: {
        ...cleanup,
        runDirectoryRemoved: true,
        problems:
          this.state.failure === null
            ? cleanup.problems
            : [...cleanup.problems, `start failed: ${this.state.failure}`],
      },
    };
    await writeReportFiles(this.reportDirectory, report);
    return this.reportDirectory;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}
