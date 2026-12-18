import { writeFile } from "node:fs/promises";
import path from "node:path";

import { stringify } from "smol-toml";

import { E2E_TIME_ZONE } from "./seed/e2e-fixtures";

import type { E2ePorts, E2eRunPaths } from "./e2e-run-directory";

/** The addresses an app and a harness use to reach an instance. */
export interface E2eEndpoints {
  /** The API: `/health`, the app shell and every route of the web app. */
  readonly api: string;
  /** The Mobile WebSocket, `ws://<host>:<port>/pica-mobile`. */
  readonly mobileSocket: string;
  /** The Mobile gateway itself, which answers the file routes without the entrance. */
  readonly mobileGateway: string;
  /** The local entrance; the app's file requests go through it. */
  readonly ingress: string;
}

/**
 * Names the addresses of an instance.
 * @param listenAddress - Interface the instance listens on.
 * @param ports - Its ports.
 * @returns The addresses; a wildcard interface is reached through loopback.
 */
export function e2eEndpoints(
  listenAddress: string,
  ports: E2ePorts,
): E2eEndpoints {
  const host = ["0.0.0.0", "::"].includes(listenAddress)
    ? "127.0.0.1"
    : listenAddress;
  const authority = host.includes(":") ? `[${host}]` : host;
  return {
    api: `http://${authority}:${String(ports.api)}`,
    mobileSocket: `ws://${authority}:${String(ports.mobile)}/pica-mobile`,
    mobileGateway: `http://${authority}:${String(ports.mobile)}`,
    ingress: `http://${authority}:${String(ports.ingress)}`,
  };
}

/**
 * Writes the configuration of the instance.
 * @param paths - The run.
 * @param network - Interface and ports.
 * @param databaseUrl - Address of the private database, with its password.
 * @remarks
 * The setup is finished (`firstRun = false`), so no wizard and no one-time
 * link exist. `databasePath` only names the data directory (or its short
 * link, see {@link E2eRunPaths.instanceDataDirectory}); PostgreSQL is the
 * database. The file is private because it holds the database password.
 */
export async function writeInstanceConfig(
  paths: E2eRunPaths,
  network: { readonly listenAddress: string; readonly ports: E2ePorts },
  databaseUrl: string,
): Promise<void> {
  const endpoints = e2eEndpoints(network.listenAddress, network.ports);
  const document = {
    firstRun: false,
    port: network.ports.api,
    listenAddress: network.listenAddress,
    databasePath: path.join(paths.instanceDataDirectory, "pages.duckdb"),
    databaseUrl,
    publicUrl: endpoints.ingress,
    picaMobilePort: network.ports.mobile,
    logRetentionDays: 1,
  };
  await writeFile(paths.configFile, stringify(document), { mode: 0o600 });
}

/**
 * The simulation switches that replace every provider of the instance.
 * @remarks
 * Each is honored by Pages only outside production, so the instance runs with
 * `NODE_ENV=development`: agent answers and plan runs are produced by the
 * simulated agent, quota readings of Claude and OpenRouter by the quota
 * simulation, speech recognition and synthesis by their simulations, push
 * notifications are printed instead of sent to FCM, and Google Drive is an
 * in-memory drive. No request leaves the machine for a model or a service.
 */
export const PROVIDER_SIMULATION = {
  NODE_ENV: "development",
  PAGES_AGENT_SIMULATION: "1",
  PAGES_AGENT_SIMULATION_SCENARIO: "ok",
  PAGES_QUOTA_SIMULATION: "1",
  PAGES_STT_SIMULATION: "1",
  PAGES_STT_SIMULATION_SCENARIO: "ok",
  PAGES_TTS_SIMULATION: "1",
  PAGES_TTS_SIMULATION_SCENARIO: "ok",
  PAGES_PUSH_SIMULATION: "1",
  PAGES_GOOGLE_DRIVE_SIMULATION: "1",
} as const;

/** The files that steer the simulations of a running instance. */
export interface SimulationFiles {
  /** Per connection: whether a quota query answers, fails or answers late. */
  readonly quota: string;
  /** The scenario of the simulated agent: `ok`, `slow`, `failed` and others. */
  readonly agentScenario: string;
}

/**
 * Names the steering files of a run; the control endpoint writes them.
 * @param paths - The run.
 * @returns The files below the simulation directory of the run.
 */
export function simulationFiles(paths: E2eRunPaths): SimulationFiles {
  return {
    quota: path.join(paths.simulationDirectory, "quota.json"),
    agentScenario: path.join(paths.simulationDirectory, "agent-scenario"),
  };
}

/**
 * The environment of every process of the instance.
 * @param paths - The run.
 * @param logLevel - The log level of the instance, or `null` for its default.
 * @returns A complete environment: no variable of the caller reaches the
 * instance except `PATH`, so no provider key, token or Pages setting leaks in.
 * @remarks
 * `HOME` lies in the run directory, so `~/.pages`, the temporary files and
 * every tool cache of the instance stay inside it. The server runs in the
 * time zone of the test data, which the calendar falls back to.
 */
export function instanceEnvironment(
  paths: E2eRunPaths,
  logLevel: string | null,
): NodeJS.ProcessEnv {
  const files = simulationFiles(paths);
  return {
    ...(logLevel === null ? {} : { PAGES_LOG_LEVEL: logLevel }),
    PATH: process.env.PATH,
    HOME: paths.homeDirectory,
    LANG: "C.UTF-8",
    TZ: E2E_TIME_ZONE,
    TMPDIR: paths.temporaryDirectory,
    ...PROVIDER_SIMULATION,
    PAGES_QUOTA_SIMULATION_FILE: files.quota,
    PAGES_AGENT_SIMULATION_SCENARIO_FILE: files.agentScenario,
  };
}
