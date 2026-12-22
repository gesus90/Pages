import { AgentError } from "@/backend/error/AgentErrors";
import {
  isApiProvider,
  ZAI_CODING_PLAN_PROVIDER,
} from "@/definition/AgentConnection";
import { logCaughtError } from "@/backend/logging/Logger";

import { AntigravityCli } from "./AntigravityCli";
import { ClaudeCodeCli } from "./ClaudeCodeCli";
import { CodexCli } from "./CodexCli";
import { CliToolExecution } from "./CliToolExecution";
import { prepareCliUsageHome } from "./CliUsageHome";
import { OpenCodeCli } from "./OpenCodeCli";
import { OpenCodeCredentialStore } from "./OpenCodeCredentialStore";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { InstanceSecretCipher } from "@/backend/security/InstanceSecretCipher";
import type {
  AgentCheckKind,
  CliProviderId,
} from "@/definition/AgentConnection";
import type { ProviderCheckOutcome } from "@/backend/agents/providers/ProviderContracts";
import type { AgentCatalogModel } from "@/definition/AgentModelCatalog";
import type { AntigravityQuotaGroup } from "@/definition/AntigravityQuota";
import type { CodexResetOutcome } from "@/definition/CodexResetCredit";
import type { AgentCredentialStore } from "./AgentCredentialStore";
import type { ClaudeUsageReading } from "./ClaudeUsageResult";
import type { CliHome, CliLoginAdapter, CliToolAdapter } from "./CliContracts";
import type { CodexUsageReading } from "./CodexUsageResult";
import type { OpenCodeKeyInput } from "./OpenCodeCredentials";
import type { CliLocator } from "./CliLocator";
import type { CliProcessRunner } from "./CliProcessRunner";

import type { AgentToolManagerService } from "@/backend/service/agents/tools/AgentToolManagerService";

interface RuntimeDependencies {
  readonly tools?: AgentToolManagerService;
  readonly cipher?: InstanceSecretCipher;
  readonly store: AgentCredentialStore;
  readonly locator: CliLocator;
  readonly runner: CliProcessRunner;
}

/** The login file of Claude Code inside its configuration folder. */
const CLAUDE_LOGIN_FILE = ".credentials.json";

/** The login file of Codex inside its home, with the file-backed store the connections use. */
const CODEX_LOGIN_FILE = "auth.json";

/** Bridges safe connection metadata to isolated CLI adapters. */
export class AgentCliRuntime {
  private readonly dependencies: RuntimeDependencies;

  public constructor(dependencies: RuntimeDependencies) {
    this.dependencies = dependencies;
  }

  /** Ensures the approved CLI for an operation, or uses a generation pinned by a verified session. */
  public async adapter(
    provider: CliProviderId,
    file?: string,
  ): Promise<CliToolAdapter> {
    const execution = await this.execution(provider, file);
    switch (provider) {
      case "codex_cli":
        return new CodexCli(execution);
      case "claude_code":
        return new ClaudeCodeCli(execution);
      case "antigravity":
        return new AntigravityCli(execution);
      case "opencode":
        return new OpenCodeCli(execution, this.dependencies.cipher);
    }
  }

  /**
   * Resolves a CLI that signs in through its own interactive account flow.
   * @throws {AgentError} `provider_invalid` for OpenCode, which signs in with a provider key.
   */
  public async loginAdapter(provider: CliProviderId): Promise<CliLoginAdapter> {
    if (provider === "opencode") throw new AgentError("provider_invalid");
    const execution = await this.execution(provider);
    if (provider === "antigravity") return new AntigravityCli(execution);
    return provider === "codex_cli"
      ? new CodexCli(execution)
      : new ClaudeCodeCli(execution);
  }

  /** Resolves the OpenCode adapter, which also stores the provider key. */
  public async openCode(): Promise<OpenCodeCli> {
    return new OpenCodeCli(
      await this.execution("opencode"),
      this.dependencies.cipher,
    );
  }

  /**
   * Version, local login status and the optional test all share the caller's deadline.
   * @remarks
   * The check also runs beside a native session of the connection, as the
   * catalog listing and a further session do: it reads the sign-in in the
   * connection's home and never signs out. The caller decides what a failed
   * check means for the stored sign-in and keeps it while agent runs use the
   * connection, so a probe that fails for a moment never ends their sessions.
   */
  public async check(
    connection: AgentConnectionRecord,
    kind: AgentCheckKind,
    signal: AbortSignal,
  ): Promise<ProviderCheckOutcome> {
    if (isApiProvider(connection.provider))
      throw new AgentError("provider_invalid");
    try {
      const adapter = await this.adapter(connection.provider);
      const home = await this.dependencies.store.prepare(
        connection.id,
        connection.provider,
      );
      const version = await adapter.version(home, signal);
      if (!version.ok) return version;
      const status = await adapter.readStatus(home, signal);
      const selection = {
        model: connection.testModel,
        reasoningEffort: connection.reasoningEffort,
      };
      let outcome = status.outcome;
      if (kind === "model" && status.outcome.ok)
        outcome = await adapter.runTest(home, selection, signal);
      // A Z.AI Coding Plan key is proven by a short turn; other keys keep the status read.
      else if (status.outcome.ok && adapter instanceof OpenCodeCli)
        outcome = await adapter.checkAccess(home, selection, signal);
      await this.dependencies.store.secure(connection.id, connection.provider);
      return {
        ...outcome,
        detail: {
          ...(connection.provider === "opencode" ? status.outcome.detail : {}),
          ...outcome.detail,
          ...version.detail,
        },
      };
    } catch (error: unknown) {
      logCaughtError("AgentCliRuntime", error);

      if (error instanceof AgentError)
        return { ok: false, errorCode: error.code, detail: {} };
      throw error;
    }
  }

  /**
   * Lists the CLI's own models once this connection is signed in.
   * @param connection - A CLI connection.
   * @param signal - Deadline of the catalog refresh.
   * @returns The models the CLI offers, with their reasoning levels.
   * @throws {AgentError} `cli_not_logged_in` before a confirmed login, or the
   * CLI failure code.
   */
  public async listModels(
    connection: AgentConnectionRecord,
    signal: AbortSignal,
  ): Promise<readonly AgentCatalogModel[]> {
    if (isApiProvider(connection.provider))
      throw new AgentError("provider_invalid");
    if (connection.cliLoggedInAt === null)
      throw new AgentError("cli_not_logged_in");
    const adapter = await this.adapter(connection.provider);
    const home = await this.dependencies.store.prepare(
      connection.id,
      connection.provider,
    );
    const models = await adapter.listModels(home, signal);
    await this.dependencies.store.secure(connection.id, connection.provider);
    return models;
  }

  /**
   * Asks Claude Code for the subscription usage of a signed-in connection.
   * @param connection - A Claude Code connection.
   * @param signal - Deadline of the query.
   * @returns The subscription and plan windows the claude.ai usage endpoint reported.
   * @throws {AgentError} `provider_invalid` for another provider,
   * `cli_not_logged_in` before a confirmed login, or the CLI failure code.
   * @remarks
   * The query asks no model and runs beside a native session of the same
   * connection, see {@link withUsageHome}.
   */
  public async readClaudeUsage(
    connection: AgentConnectionRecord,
    signal: AbortSignal,
  ): Promise<ClaudeUsageReading> {
    if (connection.provider !== "claude_code")
      throw new AgentError("provider_invalid");
    if (connection.cliLoggedInAt === null)
      throw new AgentError("cli_not_logged_in");
    const cli = new ClaudeCodeCli(await this.execution(connection.provider));
    return this.withUsageHome(
      connection,
      connection.provider,
      CLAUDE_LOGIN_FILE,
      (home) => cli.readUsage(home, signal),
    );
  }

  /**
   * Asks the Codex app server for the general quota of a signed-in connection.
   * @param connection - A Codex connection.
   * @param signal - Deadline of the query.
   * @returns The plan, windows and limit statement the app server reported.
   * @throws {AgentError} `provider_invalid` for another provider,
   * `cli_not_logged_in` before a confirmed login, or the CLI failure code.
   * @remarks
   * The query starts no thread and no turn and runs beside a native session
   * of the same connection, see {@link withUsageHome}.
   */
  public async readCodexUsage(
    connection: AgentConnectionRecord,
    signal: AbortSignal,
  ): Promise<CodexUsageReading> {
    if (connection.provider !== "codex_cli")
      throw new AgentError("provider_invalid");
    if (connection.cliLoggedInAt === null)
      throw new AgentError("cli_not_logged_in");
    const cli = new CodexCli(await this.execution(connection.provider));
    return this.withUsageHome(
      connection,
      connection.provider,
      CODEX_LOGIN_FILE,
      (home) => cli.readUsage(home, signal),
    );
  }

  /**
   * Redeems one reset credit of a signed-in Codex connection.
   * @param connection - A Codex connection.
   * @param idempotencyKey - The UUID of this attempt, passed on unchanged.
   * @param signal - Deadline of the call.
   * @returns The outcome the Codex app server named.
   * @throws {AgentError} `provider_invalid` for another provider,
   * `cli_not_logged_in` before a confirmed login, or the CLI failure code.
   * @remarks
   * Like the usage query it starts no thread and no turn and runs beside a
   * native session of the same connection, see {@link withUsageHome}. The
   * caller has already decided that the person may redeem; this method only
   * performs the single call and never repeats it.
   */
  public async redeemCodexResetCredit(
    connection: AgentConnectionRecord,
    idempotencyKey: string,
    signal: AbortSignal,
  ): Promise<CodexResetOutcome> {
    if (connection.provider !== "codex_cli")
      throw new AgentError("provider_invalid");
    if (connection.cliLoggedInAt === null)
      throw new AgentError("cli_not_logged_in");
    const cli = new CodexCli(await this.execution(connection.provider));
    return this.withUsageHome(
      connection,
      connection.provider,
      CODEX_LOGIN_FILE,
      (home) => cli.redeemResetCredit(home, idempotencyKey, signal),
    );
  }

  /**
   * Asks Antigravity for the quota groups of a signed-in connection.
   * @param connection - An Antigravity connection.
   * @param signal - Deadline of the query.
   * @returns The groups and windows the adapter reported.
   * @throws {AgentError} `provider_invalid` for another provider,
   * `cli_not_logged_in` before a confirmed login, or the CLI failure code.
   * @remarks
   * Without a native session the query runs in the connection's own context.
   * While a session uses that context, the query runs beside it in a private
   * usage home with a copy of the token, see
   * {@link AntigravityCli.readUsageBeside}: the context is then only
   * inspected, never prepared or secured, so no file of the session changes
   * and no walk over its folders delays the query. A running answer is
   * therefore neither a reason to skip the query nor disturbed by it.
   */
  public async readAntigravityUsage(
    connection: AgentConnectionRecord,
    signal: AbortSignal,
  ): Promise<readonly AntigravityQuotaGroup[]> {
    if (connection.provider !== "antigravity")
      throw new AgentError("provider_invalid");
    if (connection.cliLoggedInAt === null)
      throw new AgentError("cli_not_logged_in");
    const { runner, store } = this.dependencies;
    const cli = new AntigravityCli(await this.execution(connection.provider));
    if (runner.hasSession(store.paths(connection.id, connection.provider)))
      return cli.readUsageBeside(
        await store.inspect(connection.id, connection.provider),
        signal,
      );
    const home = await store.prepare(connection.id, connection.provider);
    try {
      return await cli.readUsage(home, signal);
    } finally {
      await store.secure(connection.id, connection.provider);
    }
  }

  /**
   * Reads the Z.AI Coding Plan key stored with an OpenCode connection.
   * @param connection - An OpenCode connection with a stored Coding Plan key.
   * @returns The key, for a server-side quota query only.
   * @throws {AgentError} `provider_invalid` for another connection,
   * `cli_not_logged_in` while no key is confirmed, or `api_key_required`
   * when no Coding Plan key can be read.
   * @remarks
   * The key is read from the encrypted file without preparing the home and
   * without starting OpenCode, so a running session of the connection keeps
   * its files, modes and process untouched.
   */
  public async readZaiCodingPlanKey(
    connection: AgentConnectionRecord,
  ): Promise<string> {
    if (
      connection.provider !== "opencode" ||
      connection.cliAccountLabel !== ZAI_CODING_PLAN_PROVIDER
    )
      throw new AgentError("provider_invalid");
    if (connection.cliLoggedInAt === null)
      throw new AgentError("cli_not_logged_in");
    const home = this.dependencies.store.paths(connection.id, "opencode");
    const credentials = new OpenCodeCredentialStore(this.dependencies.cipher);
    let own: OpenCodeKeyInput | null;
    try {
      own = await credentials.readOwn(home);
    } catch (error: unknown) {
      if (error instanceof AgentError) throw error;
      logCaughtError("AgentCliRuntime", error);
      throw new AgentError("api_key_required");
    }
    if (own?.modelProvider !== ZAI_CODING_PLAN_PROVIDER)
      throw new AgentError("api_key_required");
    return own.apiKey;
  }

  /** Local deletion remains mandatory even if the CLI cannot revoke its remote session. */
  public async cleanup(connection: AgentConnectionRecord): Promise<void> {
    if (isApiProvider(connection.provider))
      throw new AgentError("provider_invalid");
    if (this.dependencies.store.isBound(connection.id, connection.provider))
      return;
    try {
      const adapter = await this.adapter(connection.provider);
      const home = await this.dependencies.store.prepare(
        connection.id,
        connection.provider,
      );
      await adapter.logout(home, AbortSignal.timeout(15_000));
    } catch (caughtError: unknown) {
      logCaughtError("AgentCliRuntime", caughtError);

      // Directory removal is the authoritative local cleanup, including a missing CLI.
    }
    await this.dependencies.store.remove(connection.id, connection.provider);
  }

  /**
   * Runs a usage query in the home that fits the connection's state.
   * @param connection - The connection to ask about.
   * @param provider - The CLI provider of that connection.
   * @param credentialFile - The login file of the CLI inside its configuration folder.
   * @param read - The query, which receives the home to run in.
   * @remarks
   * Without a native session the query runs in the connection's own home.
   * While a session uses that home, the query gets a private home with a copy
   * of the login only, so it never touches the files the session works with;
   * a login it refreshed is handed back only while the connection's file is
   * unchanged, so the query cannot invalidate the session's sign-in. A running
   * answer is therefore neither a reason to skip the query nor disturbed by it.
   */
  private async withUsageHome<T>(
    connection: AgentConnectionRecord,
    provider: CliProviderId,
    credentialFile: string,
    read: (home: CliHome) => Promise<T>,
  ): Promise<T> {
    const { runner, store } = this.dependencies;
    const isHeld = runner.hasSession(store.paths(connection.id, provider));
    const own = await store.prepare(connection.id, provider);
    try {
      if (!isHeld) return await read(own);
      const usage = await prepareCliUsageHome(own, credentialFile);
      try {
        return await read(usage.home);
      } finally {
        await usage.release();
      }
    } finally {
      await store.secure(connection.id, provider);
    }
  }

  private async execution(
    provider: CliProviderId,
    file?: string,
  ): Promise<CliToolExecution> {
    if (file)
      return new CliToolExecution(this.dependencies.runner, file, provider);
    // The verified generation itself, so a concurrent activation cannot split one operation across two CLIs.
    const location = this.dependencies.tools
      ? { path: (await this.dependencies.tools.ensureProvider(provider)).file }
      : await this.dependencies.locator.find(provider);
    if (!location.path) throw new AgentError("cli_not_found");
    return new CliToolExecution(
      this.dependencies.runner,
      location.path,
      provider,
    );
  }
}
