import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

import { processesNaming } from "../postgres-restore-check/postgres-programs";

import type { ChildProcess } from "node:child_process";

import type { E2eRunPaths } from "./e2e-run-directory";

/** Time a process gets to end after SIGTERM before it is killed. */
const STOP_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 200;

/** How a process of the instance is started. */
export interface InstanceProcessOptions {
  readonly parameters: readonly string[];
  readonly workingDirectory: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly logFile: string;
}

/** One process of the instance, started in its own process group. */
export class InstanceProcess {
  /** Short name used in the state and the report, such as `api`. */
  public readonly name: string;
  private readonly child: ChildProcess;
  private readonly exit: Promise<number | null>;
  private isEnded = false;
  private endDescription = "still running";

  private constructor(name: string, child: ChildProcess) {
    this.name = name;
    this.child = child;
    this.exit = new Promise((resolve) => {
      child.once("exit", (code, signal) => {
        this.isEnded = true;
        this.endDescription =
          signal === null ? `exit code ${String(code)}` : `signal ${signal}`;
        resolve(code);
      });
      child.once("error", () => {
        this.isEnded = true;
        resolve(null);
      });
    });
  }

  /**
   * Starts a program and appends everything it prints to a log file.
   * @param name - Short name of the process.
   * @param command - The program.
   * @param options - Parameters, working directory, environment and log file.
   * @returns The running process.
   */
  public static start(
    name: string,
    command: string,
    options: InstanceProcessOptions,
  ): InstanceProcess {
    const log = createWriteStream(options.logFile, { flags: "a", mode: 0o600 });
    const child = spawn(command, [...options.parameters], {
      cwd: options.workingDirectory,
      env: options.environment,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    child.stdout?.pipe(log, { end: false });
    child.stderr?.pipe(log, { end: false });
    child.once("close", () => log.end());
    return new InstanceProcess(name, child);
  }

  /** The process identifier, or `null` when the program never started. */
  public get pid(): number | null {
    return this.child.pid ?? null;
  }

  /** Whether the process still runs. */
  public isRunning(): boolean {
    return !this.isEnded;
  }

  /**
   * Stops the process group: SIGTERM first, SIGKILL after the timeout.
   * @returns The exit code, or `null` when a signal ended it.
   */
  public async stop(): Promise<number | null> {
    if (this.isEnded) return this.exit;
    this.signal("SIGTERM");
    const timer = setTimeout(() => this.signal("SIGKILL"), STOP_TIMEOUT_MS);
    try {
      return await this.exit;
    } finally {
      clearTimeout(timer);
      // Children of the process, such as agent tools, end with its group.
      this.signal("SIGKILL");
    }
  }

  /** How the process ended, or `still running`. */
  public get ending(): string {
    return this.endDescription;
  }

  /** Resolves when the process ended, with its exit code. */
  public whenEnded(): Promise<number | null> {
    return this.exit;
  }

  private signal(signal: NodeJS.Signals): void {
    const { pid } = this.child;
    if (pid === undefined) return;
    try {
      process.kill(-pid, signal);
    } catch {
      // The group is gone already; there is nothing left to signal.
      this.isEnded = true;
    }
  }
}

/**
 * Picks free loopback ports.
 * @param count - How many different ports are needed.
 * @returns The ports.
 */
export async function pickFreePorts(count: number): Promise<number[]> {
  const holders = await Promise.all(
    Array.from({ length: count }, () => holdPort()),
  );
  const ports = holders.map((holder) => holder.port);
  await Promise.all(holders.map((holder) => holder.release()));
  return ports;
}

function holdPort(): Promise<{
  readonly port: number;
  release(): Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("The loopback address has no port."));
        return;
      }
      resolve({
        port: address.port,
        release: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

/**
 * Waits until an HTTP address answers as wanted.
 * @param url - The address.
 * @param watched - A process that must keep running while waiting.
 * @param timeoutMs - How long to wait.
 * @throws When the process ends or the time is up.
 */
export async function waitForHealth(
  url: string,
  watched: InstanceProcess,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!watched.isRunning())
      throw new Error(
        `The ${watched.name} process ended while starting (${watched.ending}).`,
      );
    if (await answersOk(url)) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`${url} did not answer in time.`);
}

async function answersOk(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    // The server is not listening yet; the caller tries again.
    return false;
  }
}

/** Finds processes naming instance resources. The run directory itself is also an argument of the control CLI. */
export async function processesOfInstance(
  paths: E2eRunPaths,
): Promise<readonly number[]> {
  const resources = [
    paths.homeDirectory,
    paths.postgresRoot,
    paths.logDirectory,
    paths.temporaryDirectory,
    path.join(paths.directory, "workspace"),
  ];
  const matches = await Promise.all(
    resources.map((resource) => processesNaming(resource)),
  );
  return [...new Set(matches.flat())];
}
