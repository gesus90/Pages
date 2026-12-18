import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";

/** What a finished program printed and how it ended. */
export interface CommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Where and how a program runs. */
export interface CommandOptions {
  readonly workingDirectory: string;
  /** The whole environment of the program; nothing is inherited. */
  readonly environment: NodeJS.ProcessEnv;
  /** Append the output to this file instead of collecting it. */
  readonly logFile?: string;
}

/**
 * Runs a program and waits until it ended.
 * @param command - The program.
 * @param parameters - Its parameters.
 * @param options - Where and how it runs.
 * @returns How it ended; a program that cannot start rejects.
 * @remarks
 * With a log file the output is streamed there, so a long build never fills
 * memory, and the result holds no output.
 */
export function runCommand(
  command: string,
  parameters: readonly string[],
  options: CommandOptions,
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const log =
      options.logFile === undefined
        ? null
        : createWriteStream(options.logFile, { flags: "a", mode: 0o600 });
    const child = spawn(command, [...parameters], {
      cwd: options.workingDirectory,
      env: options.environment,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    if (log === null) {
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    } else {
      child.stdout.pipe(log, { end: false });
      child.stderr.pipe(log, { end: false });
    }
    child.once("error", reject);
    child.once("close", (exitCode) => {
      log?.end();
      resolve({ exitCode, stdout, stderr });
    });
  });
}

/**
 * Runs a program that has to succeed.
 * @param command - The program.
 * @param parameters - Its parameters.
 * @param options - Where and how it runs.
 * @returns What it printed.
 * @throws When it ends with another exit code than 0.
 */
export async function runSuccessfully(
  command: string,
  parameters: readonly string[],
  options: CommandOptions,
): Promise<CommandResult> {
  const result = await runCommand(command, parameters, options);
  if (result.exitCode !== 0)
    throw new Error(
      `${command} ${parameters.join(" ")} ended with exit code ${String(result.exitCode)}${
        options.logFile === undefined
          ? `: ${result.stderr.trim()}`
          : `; see ${options.logFile}.`
      }`,
    );
  return result;
}

/**
 * The environment of programs that run on behalf of the operator, such as git
 * and the build: the login environment without Pages settings.
 * @returns A copy without any `PAGES_` variable.
 */
export function operatorEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env))
    if (!name.startsWith("PAGES_")) environment[name] = value;
  return environment;
}
