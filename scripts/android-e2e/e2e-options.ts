import { parseArgs } from "node:util";

/** The commands of `pnpm run android-e2e`. */
export const E2E_COMMANDS = [
  "run",
  "instance",
  "ready",
  "credentials",
  "report",
  "stop",
  "cleanup",
] as const;

export type E2eCommand = (typeof E2E_COMMANDS)[number];

/** What the command line asks for. */
export interface E2eOptions {
  readonly command: E2eCommand;
  /** Commit, branch or tag to start the instance from; `null` takes `HEAD`. */
  readonly commit: string | null;
  /** Interface of the API, the Mobile gateway and the entrance. */
  readonly listenAddress: string;
  /** Where the report and the cleaned logs go; `null` takes the default. */
  readonly outputDirectory: string | null;
  /** The run to talk to; `null` takes the only run that exists. */
  readonly runDirectory: string | null;
  /**
   * Folder for runs, cached builds and reports; `null` takes
   * `~/.pages/tmp/android-e2e`. The path of a run must stay short: the plan
   * runtime binds a unix socket below it, and such a path is limited to about
   * 100 characters.
   */
  readonly workDirectory: string | null;
  /** `PAGES_LOG_LEVEL` of the instance; `null` keeps the default (`info`). */
  readonly logLevel: string | null;
  /**
   * The suite of the Pica Mobile runner the instance is seeded for; `null`
   * seeds the data of every suite.
   */
  readonly suite: string | null;
  /** Whether a cached build of the commit is thrown away first. */
  readonly isRebuild: boolean;
  /** Whether `cleanup` also removes a run whose owner process still lives. */
  readonly isForced: boolean;
}

/** Raised for a command line that cannot be understood. */
export class E2eUsageError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "E2eUsageError";
  }
}

export const E2E_USAGE = `Usage: pnpm run android-e2e <command> [options]

Commands
  run          Build the commit, start an isolated instance (own PostgreSQL
               server, own data directory, seeded test data, simulated
               providers, local entrance), wait until it is ready and keep it
               running until SIGINT or SIGTERM or \`stop\`. Writes the report
               and the cleaned logs and removes everything at the end.
  instance     The same instance for the Pica Mobile runner
               (\`pnpm run test:e2e:instance\`): builds this tree, takes its
               settings from the PICA_E2E_* variables, writes the descriptor
               e2e-instance.v1 when ready, offers the control endpoint and
               stops when the stop file appears or on SIGTERM.
  ready        Check a running instance: processes, health, Mobile WebSocket,
               file routes through the entrance and the seeded data.
  credentials  Print the user names and passwords of the test accounts.
  report       Write the report of a running instance without stopping it.
  stop         Ask the owner of a run to stop and clean up, and wait for it.
  cleanup      Remove what a run left behind after its owner was killed.

Options
  --commit <rev>             Commit, branch or tag to run (default HEAD).
  --listen-address <addr>    Interface to listen on (default 127.0.0.1).
  --output <directory>       Report directory (default below ~/.pages/tmp/android-e2e/reports).
  --run-directory <dir>      The run to use for ready, credentials, report, stop and cleanup.
  --work-directory <dir>     Folder of runs, builds and reports (default ~/.pages/tmp/android-e2e);
                             keep it short, a unix socket path below it is limited to ~100 characters.
  --log-level <level>        PAGES_LOG_LEVEL of the instance (default info); debug also logs caught errors.
  --suite <name>             Seed for one suite of the Pica Mobile runner (default: every suite).
  --rebuild                  Discard the cached build of the commit.
  --force                    cleanup: also remove a run whose owner still lives.

Exit code: 0 success, 1 a check failed, 2 setup or cleanup failed, 3 interrupted, 64 wrong usage.`;

const DEFAULT_LISTEN_ADDRESS = "127.0.0.1";

function isCommand(value: string): value is E2eCommand {
  return E2E_COMMANDS.some((command) => command === value);
}

/**
 * Reads the command line.
 * @param argumentList - Arguments after the script name.
 * @returns The command and its options.
 * @throws {E2eUsageError} For an unknown command or option.
 */
export function parseE2eOptions(argumentList: readonly string[]): E2eOptions {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argumentList],
      allowPositionals: true,
      options: {
        commit: { type: "string" },
        "listen-address": { type: "string" },
        output: { type: "string" },
        "run-directory": { type: "string" },
        "work-directory": { type: "string" },
        "log-level": { type: "string" },
        suite: { type: "string" },
        rebuild: { type: "boolean" },
        force: { type: "boolean" },
      },
    });
  } catch (error: unknown) {
    throw new E2eUsageError(
      error instanceof Error ? error.message : "Wrong command line.",
    );
  }
  const [command, ...rest] = parsed.positionals;
  if (command === undefined || !isCommand(command) || rest.length > 0)
    throw new E2eUsageError("Name exactly one known command.");
  const values = parsed.values;
  return {
    command,
    commit: values.commit ?? null,
    listenAddress: values["listen-address"] ?? DEFAULT_LISTEN_ADDRESS,
    outputDirectory: values.output ?? null,
    runDirectory: values["run-directory"] ?? null,
    workDirectory: values["work-directory"] ?? null,
    logLevel: values["log-level"] ?? null,
    suite: values.suite ?? null,
    isRebuild: values.rebuild === true,
    isForced: values.force === true,
  };
}
