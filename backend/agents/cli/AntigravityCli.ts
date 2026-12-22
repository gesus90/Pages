import { lstat } from "node:fs/promises";
import path from "node:path";

import { methods, RequestError } from "@agentclientprotocol/sdk";

import { requireManagedAntigravityConfiguration } from "@/backend/agents/acp/AntigravityConfiguration";
import {
  ANTIGRAVITY_APP_DATA_DIRECTORY,
  ANTIGRAVITY_EFFORT_OPTION,
  ANTIGRAVITY_TOKEN_FILE,
  antigravityAcpArguments,
} from "@/backend/agents/acp/AntigravityAcpLaunch";
import {
  isCatalogModelId,
  reasoningLevels,
  reasoningWithoutLevels,
} from "@/backend/agents/catalog/CatalogParsing";
import { findAcpSelectOption } from "@/backend/agents/acp/AcpConfigOptions";
import { AgentError } from "@/backend/error/AgentErrors";
import { logEvent } from "@/backend/logging/Logger";
import { MODEL_TEST_PROMPT } from "@/definition/AgentConnection";

import { AntigravityProtocol, antigravityFailure } from "./AntigravityProtocol";
import {
  readAntigravityEnvelopeOutcome,
  readAntigravityUsage,
} from "./AntigravityUsageResult";
import { readAntigravityChallenge } from "./CliLoginParser";
import { prepareCliUsageHome } from "./CliUsageHome";

import type {
  CliHome,
  CliLoginAdapter,
  CliLoginChallenge,
  CliRunningProcess,
  CliProcessResult,
  CliModelSelection,
  CliStatusOutcome,
} from "./CliContracts";
import type { AntigravityEnvelopeOutcome } from "./AntigravityUsageResult";
import type { CliToolExecution } from "./CliToolExecution";
import type { ProviderCheckOutcome } from "@/backend/agents/providers/ProviderContracts";
import type { AgentCatalogModel } from "@/definition/AgentModelCatalog";
import type { AntigravityQuotaGroup } from "@/definition/AntigravityQuota";
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import type { AgentErrorCode } from "@/backend/error/AgentErrors";

/** The largest number of models one ACP picker may offer. */
const PICKER_LIMIT = 1000;

/** The CLI's read-only quota command, answered without an agent turn. */
const USAGE_ARGUMENTS = ["--print", "/usage", "--output-format", "json"];

/** The name print mode reports for the answered quota command. */
const USAGE_COMMAND = "usage";

/** Stage timeout of the quota command, inside the deadline of a quota query. */
const USAGE_TIMEOUT_MILLISECONDS = 25_000;

/** The token of the connection, below its configuration folder. */
const USAGE_LOGIN_FILE = path.join(
  ANTIGRAVITY_APP_DATA_DIRECTORY,
  ANTIGRAVITY_TOKEN_FILE,
);

/** The personal settings a sign-in writes beside the token, when it wrote them. */
const USAGE_SETTINGS_FILE = path.join(
  ANTIGRAVITY_APP_DATA_DIRECTORY,
  "settings.json",
);

/** What the CLI prints when its sign-in no longer works. */
const SIGN_IN_REQUEST =
  /\b(?:authentication required|authentication failed|not logged into antigravity)\b/iu;

/** The step of a quota query that failed, for the server log. */
type UsageStage = "sign_in" | "configuration" | "command" | "answer";

/** Whether the CLI asks for a sign-in instead of answering. */
function isSignInRequest(output: string): boolean {
  return (
    readAntigravityChallenge(output) !== null || SIGN_IN_REQUEST.test(output)
  );
}

/** Logs the failed step of a quota query with its code, without any output. */
function logUsageFailure(stage: UsageStage, code: AgentErrorCode): void {
  logEvent({
    level: "warn",
    event: "antigravity.usage.failed",
    component: "AntigravityCli",
    message: `The Antigravity quota query failed at the ${stage} step`,
    metadata: { provider: "antigravity", stage, code },
  });
}

/**
 * Logs the failed step of a quota query and names its code.
 * @remarks
 * A connection without a sign-in is the card's own status, not a fault, and
 * is not logged.
 */
function usageFailure(
  error: unknown,
  stage: UsageStage,
  signal: AbortSignal,
): AgentError {
  const code = antigravityFailure(error, signal);
  if (stage !== "sign_in") logUsageFailure(stage, code);
  return new AgentError(code);
}

/** Whether an envelope is the successful, model-free answer of the quota command. */
function isUsageAnswer(envelope: AntigravityEnvelopeOutcome): boolean {
  return (
    envelope.status === "SUCCESS" &&
    envelope.command === USAGE_COMMAND &&
    envelope.turns === 0
  );
}

/** Logs a complete usage answer of a command that was ended at its deadline. */
function logAnswerAtDeadline(exitCode: number | null): void {
  logEvent({
    level: "warn",
    event: "antigravity.usage.answer_at_deadline",
    component: "AntigravityCli",
    message:
      "The Antigravity quota command was ended at its deadline after it had printed a complete usage answer; the answer is used",
    metadata: { provider: "antigravity", exitCode },
  });
}

/**
 * Logs an answer of the quota command that is no successful usage answer.
 * @remarks
 * Only the exit code and the fixed words and counts of the envelope are
 * logged; the reported text can name the account.
 */
function logUsageEnvelope(
  exitCode: number | null,
  envelope: AntigravityEnvelopeOutcome,
): void {
  logEvent({
    level: "warn",
    event: "antigravity.usage.unexpected_answer",
    component: "AntigravityCli",
    message:
      "The Antigravity quota command gave no successful usage answer (operation: answered command, count: agent turns)",
    metadata: {
      provider: "antigravity",
      exitCode,
      status: envelope.status,
      operation: envelope.command,
      count: envelope.turns,
    },
  });
}

/** One model of the ACP picker: its selector and its display name. */
interface PickerEntry {
  readonly value: string;
  readonly name: string;
}

/** Every entry of the session's `model` select, also those inside groups. */
function pickerEntries(
  options: readonly SessionConfigOption[],
): readonly PickerEntry[] {
  const picker = options.find(
    (option) => option.id === "model" && option.type === "select",
  );
  if (!picker || picker.type !== "select")
    throw new AgentError("cli_unexpected_output");
  const entries = picker.options.flatMap((entry) =>
    "group" in entry ? entry.options : [entry],
  );
  if (entries.length === 0 || entries.length > PICKER_LIMIT)
    throw new AgentError("cli_unexpected_output");
  return entries;
}

/** Logs why one offered model is not part of the catalog. */
function logSkippedModel(entry: PickerEntry, reason: string): void {
  logEvent({
    level: "warn",
    event: "antigravity.catalog.model_skipped",
    component: "AntigravityCli",
    message: `Antigravity model "${entry.value}" (${entry.name}) left out of the catalog`,
    metadata: { provider: "antigravity", reason },
  });
}

/** Whether a failure belongs to one model's selection rather than to the whole session. */
function isModelRefusal(error: unknown, signal: AbortSignal): boolean {
  return (
    !signal.aborted &&
    (error instanceof AgentError || error instanceof RequestError)
  );
}

/**
 * Selects one offered model and reads its own thinking levels.
 * @returns The catalog entry, or `null` when Pages cannot accept the
 * selector or the adapter refuses to select it; the reason is logged.
 * @throws The failure of the session itself, such as a closed connection or
 * an aborted listing.
 */
async function readCatalogModel(
  protocol: AntigravityProtocol,
  input: {
    readonly sessionId: string;
    readonly options: readonly SessionConfigOption[];
    readonly entry: PickerEntry;
    readonly signal: AbortSignal;
  },
): Promise<AgentCatalogModel | null> {
  const { entry } = input;
  if (!isCatalogModelId(entry.value)) {
    logSkippedModel(entry, "selector_invalid");
    return null;
  }
  let options: readonly SessionConfigOption[];
  try {
    options = await protocol.select(input.sessionId, input.options, {
      id: "model",
      value: entry.value,
      error: "plan_model_unavailable",
    });
  } catch (error: unknown) {
    if (!isModelRefusal(error, input.signal)) throw error;
    logSkippedModel(
      entry,
      error instanceof AgentError ? error.code : "selection_refused",
    );
    return null;
  }
  const thinking = findAcpSelectOption(options, ANTIGRAVITY_EFFORT_OPTION);
  return {
    id: entry.value,
    name: entry.name,
    contextWindow: null,
    promptPrice: null,
    completionPrice: null,
    isFree: false,
    ...(thinking
      ? reasoningLevels(thinking.values, thinking.currentValue)
      : reasoningWithoutLevels("unknown")),
  };
}

/** Uses oauth-personal through `agy acp` in the connection's isolated context. */
export class AntigravityCli implements CliLoginAdapter {
  public readonly provider = "antigravity";
  private readonly execution: CliToolExecution;

  public constructor(execution: CliToolExecution) {
    this.execution = execution;
  }

  /** A handshake proves the installed CLI's ACP version without a login or model call. */
  public async version(
    home: CliHome,
    signal: AbortSignal,
  ): Promise<ProviderCheckOutcome> {
    return this.check(home, signal, async (protocol) => ({
      ok: true,
      detail: { cliVersion: (await protocol.initialize()).agentInfo?.version },
    }));
  }

  /** Checks the actual ACP context; never claims that an agy terminal login is sufficient. */
  public async readStatus(
    home: CliHome,
    signal: AbortSignal,
  ): Promise<CliStatusOutcome> {
    const outcome = await this.check(home, signal, async (protocol) => {
      await this.requireLogin(home);
      await protocol.initialize();
      await protocol.newSession(home);
      return { ok: true, detail: { authMethod: "oauth-personal" } };
    });
    return { outcome, accountLabel: null };
  }

  /**
   * Runs the official headless sign-in, `agy acp --login`, in the given context.
   * @remarks
   * The CLI prints Google's PKCE authorization URL and waits for the code of
   * Google's Antigravity page, which the administrator pastes into Pages. The
   * token lands in this context only; the caller moves it into the connection
   * after a confirmed status check.
   */
  public startLogin(
    home: CliHome,
    onChallenge: (challenge: CliLoginChallenge) => void,
  ): CliRunningProcess {
    const [command, ...options] = antigravityAcpArguments(home);
    let running: CliRunningProcess | null = null;
    let cancelled: AgentErrorCode | null = null;
    const refused = (code: AgentErrorCode): CliProcessResult => ({
      exitCode: 1,
      stdout: "",
      stderr: "",
      errorCode: code,
    });
    const completed = requireManagedAntigravityConfiguration(home).then(
      () => {
        // A cancel that arrived during the configuration check starts nothing.
        if (cancelled) return refused(cancelled);
        running = this.execution.startLogin(home, {
          arguments: [command, "--login", ...options],
          parse: readAntigravityChallenge,
          onChallenge,
        });
        return running.completed;
      },
      (error: unknown) =>
        refused(error instanceof AgentError ? error.code : "login_failed"),
    );
    return {
      completed,
      cancel: (code) => {
        cancelled = code;
        running?.cancel(code);
      },
      write: (code) => running?.write(code) ?? false,
    };
  }

  /** Preserves cancellation/expiry and stable provider errors without raw diagnostics. */
  public loginError(result: CliProcessResult): AgentErrorCode {
    return result.errorCode ?? "login_failed";
  }

  /**
   * Reads model family selectors and their own thinking levels, without generating output.
   * @remarks
   * Every model the ACP picker offers is listed, whatever its family: Gemini,
   * Claude, GPT-OSS or an orchestrator. One model whose selector Pages cannot
   * accept or whose selection the adapter refuses is left out with its reason
   * in the server log, so it never discards the other models of the listing.
   * A listing without a single usable model fails as before.
   */
  public async listModels(
    home: CliHome,
    signal: AbortSignal,
  ): Promise<readonly AgentCatalogModel[]> {
    await this.requireLogin(home);
    return this.withProtocol(home, signal, async (protocol) => {
      await protocol.initialize();
      const session = await protocol.newSession(home);
      const options = session.configOptions ?? [];
      const entries = pickerEntries(options);
      const models: AgentCatalogModel[] = [];
      for (const entry of entries) {
        const model = await readCatalogModel(protocol, {
          sessionId: session.sessionId,
          options,
          entry,
          signal,
        });
        if (model) models.push(model);
      }
      if (models.length === 0) throw new AgentError("cli_unexpected_output");
      return models;
    });
  }

  /**
   * Reads the quota groups of the connection's account through the CLI's
   * print-mode `/usage` command, without a model turn.
   * @param home - The connection's isolated context.
   * @param signal - Deadline of the query.
   * @returns Every group and window the CLI reported; empty when it reported
   * none.
   * @throws {AgentError} `cli_not_logged_in` without a sign-in or when the CLI
   * asks for one, `check_timeout` at the deadline, `cli_unexpected_output`
   * for an answer that is no usage answer, or the failure of the process.
   * @remarks
   * The ACP sessions of the managed CLI announce no `usage` command, and an
   * unannounced command would reach the model as a prompt. `agy --print
   * /usage --output-format json` is the CLI's documented read-only command:
   * it answers from the account's quota without an agent turn and reports
   * `num_turns: 0`. It runs in the same isolated sign-in as every other
   * Antigravity operation, so it uses exactly the account of the connection
   * and never the sign-in of a terminal. Each failure is logged with its
   * stage and fixed outcome values, never with the CLI's output.
   */
  public async readUsage(
    home: CliHome,
    signal: AbortSignal,
  ): Promise<readonly AntigravityQuotaGroup[]> {
    let stage: UsageStage = "sign_in";
    try {
      await this.requireLogin(home);
      stage = "configuration";
      await requireManagedAntigravityConfiguration(home);
      stage = "command";
      const output = await this.printUsage(home, signal);
      stage = "answer";
      return readAntigravityUsage(output);
    } catch (error: unknown) {
      throw usageFailure(error, stage, signal);
    }
  }

  /**
   * Reads the quota groups beside a running native session of the connection.
   * @param connection - The connection's own context, which the session uses.
   * @param signal - Deadline of the query.
   * @returns Every group and window the CLI reported, as {@link readUsage}.
   * @throws {AgentError} The failures of {@link readUsage}, or
   * `cli_not_executable` when the private home cannot be created.
   * @remarks
   * The token and the configuration of the connection are checked in place
   * and only read, so a connection refused without a session is refused
   * beside one as well. The command then runs in a private usage home below
   * `~/.pages/tmp/usage-homes` that holds a copy of the token and, when the
   * sign-in wrote them, of the personal settings. It writes none of the files
   * the session works with; a token it refreshed is handed back only while
   * the connection's token file is unchanged, see `prepareCliUsageHome`.
   */
  public async readUsageBeside(
    connection: CliHome,
    signal: AbortSignal,
  ): Promise<readonly AntigravityQuotaGroup[]> {
    let stage: UsageStage = "sign_in";
    try {
      await this.requireLogin(connection);
      stage = "configuration";
      await requireManagedAntigravityConfiguration(connection);
    } catch (error: unknown) {
      throw usageFailure(error, stage, signal);
    }
    const usage = await prepareCliUsageHome(connection, USAGE_LOGIN_FILE, [
      USAGE_SETTINGS_FILE,
    ]);
    try {
      return await this.readUsage(usage.home, signal);
    } finally {
      await usage.release();
    }
  }

  /** An explicit check requires the saved exact model and effort; no default model fallback. */
  public async runTest(
    home: CliHome,
    selection: CliModelSelection,
    signal: AbortSignal,
  ): Promise<ProviderCheckOutcome> {
    return this.check(home, signal, async (protocol) => {
      await this.requireLogin(home);
      if (!selection.model) throw new AgentError("plan_model_unavailable");
      await protocol.initialize();
      const session = await protocol.newSession(home);
      let options = await protocol.select(
        session.sessionId,
        session.configOptions ?? [],
        {
          id: "model",
          value: selection.model,
          error: "plan_model_unavailable",
        },
      );
      if (selection.reasoningEffort !== null)
        options = await protocol.select(session.sessionId, options, {
          id: ANTIGRAVITY_EFFORT_OPTION,
          value: selection.reasoningEffort,
          error: "plan_reasoning_unsupported",
        });
      options = await protocol.select(session.sessionId, options, {
        id: "mode",
        value: "default",
        error: "plan_permission_mode_unenforceable",
      });
      if (
        findAcpSelectOption(options, "model")?.currentValue !==
          selection.model ||
        (selection.reasoningEffort !== null &&
          findAcpSelectOption(options, ANTIGRAVITY_EFFORT_OPTION)
            ?.currentValue !== selection.reasoningEffort)
      )
        throw new AgentError("plan_context_changed");
      if (!(await protocol.test(session.sessionId, MODEL_TEST_PROMPT)))
        throw new AgentError("cli_check_failed");
      return {
        ok: true,
        detail: {
          model: selection.model,
          ...(selection.reasoningEffort
            ? { reasoningEffort: selection.reasoningEffort }
            : {}),
        },
      };
    });
  }

  /** Revokes only the isolated ACP account, and only when logout is advertised. */
  public async logout(
    home: CliHome,
    signal: AbortSignal,
  ): Promise<ProviderCheckOutcome> {
    return this.check(home, signal, async (protocol) => {
      const initialized = await protocol.initialize();
      if (!initialized.agentCapabilities?.auth?.logout)
        throw new AgentError("antigravity_acp_unsupported");
      await protocol.connection.agent.request(methods.agent.logout, {});
      return { ok: true, detail: {} };
    });
  }

  /**
   * Runs the print-mode `/usage` command and returns its standard output.
   * @throws {AgentError} `cli_not_logged_in` when the CLI asks for a sign-in,
   * the process failure code, or `cli_unexpected_output` for an envelope
   * that is no successful, model-free `usage` answer.
   * @remarks
   * Print mode waits for an authorization code when the sign-in no longer
   * works, so its sign-in prompt ends the command at once. A command that
   * printed its complete answer and was ended at the deadline only while it
   * shut down still answered; that answer is used and logged, so a valid
   * reading is stored instead of being dropped as a timeout.
   */
  private async printUsage(
    home: CliHome,
    signal: AbortSignal,
  ): Promise<string> {
    let running: CliRunningProcess | null = null;
    running = this.execution.printAntigravity(
      home,
      {
        arguments: USAGE_ARGUMENTS,
        timeoutMs: USAGE_TIMEOUT_MILLISECONDS,
        onOutput: (stdout, stderr) => {
          if (isSignInRequest(`${stdout}\n${stderr}`))
            running?.cancel("cli_not_logged_in");
        },
      },
      signal,
    );
    const result = await running.completed;
    const envelope = readAntigravityEnvelopeOutcome(result.stdout);
    if (isUsageAnswer(envelope)) {
      if (result.errorCode === null && result.exitCode === 0)
        return result.stdout;
      if (result.errorCode === "check_timeout") {
        logAnswerAtDeadline(result.exitCode);
        return result.stdout;
      }
    }
    if (result.errorCode) throw new AgentError(result.errorCode);
    logUsageEnvelope(result.exitCode, envelope);
    if (isSignInRequest(`${result.stdout}\n${result.stderr}`))
      throw new AgentError("cli_not_logged_in");
    throw new AgentError("cli_unexpected_output");
  }

  private async requireLogin(home: CliHome): Promise<void> {
    // Metadata only: the adapter alone reads or refreshes its private token.
    const token = await lstat(
      path.join(
        home.config,
        ANTIGRAVITY_APP_DATA_DIRECTORY,
        ANTIGRAVITY_TOKEN_FILE,
      ),
    ).catch(() => null);
    if (!token?.isFile() || token.isSymbolicLink())
      throw new AgentError("cli_not_logged_in");
  }

  private async check(
    home: CliHome,
    signal: AbortSignal,
    operation: (protocol: AntigravityProtocol) => Promise<ProviderCheckOutcome>,
  ): Promise<ProviderCheckOutcome> {
    try {
      return await this.withProtocol(home, signal, operation);
    } catch (error: unknown) {
      return {
        ok: false,
        errorCode: antigravityFailure(error, signal),
        detail: {},
      };
    }
  }

  private async withProtocol<T>(
    home: CliHome,
    signal: AbortSignal,
    operation: (protocol: AntigravityProtocol) => Promise<T>,
  ): Promise<T> {
    await requireManagedAntigravityConfiguration(home);
    const protocol = await AntigravityProtocol.open(this.execution, home, {
      signal,
    });
    try {
      return await operation(protocol);
    } finally {
      await protocol.close();
    }
  }
}
