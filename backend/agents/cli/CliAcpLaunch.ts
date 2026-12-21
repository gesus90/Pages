import { openCodeModelProvider } from "@/definition/AgentConnection";

import { openCodeAgentModel } from "./OpenCodeAgentModel";
import { CLI_DEFAULT_RUNTIME_MS } from "./CliPausableDeadline";

import type { AgentPlanSessionInput } from "@/backend/agents/AgentPlanExecution";
import type {
  AcpDriver,
  AcpSessionPurpose,
} from "@/backend/agents/acp/AcpDriver";
import type { McpServer } from "@agentclientprotocol/sdk";
import type { AcpLaunch } from "@/backend/agents/acp/AcpLaunch";
import type { AcpSessionRequest } from "@/backend/agents/acp/AcpSession";
import type { AcpPermissionMode } from "@/definition/AgentConfiguration";
import type { CliProviderId } from "@/definition/AgentConnection";
import type {
  CliCredentialAccess,
  CliHome,
  CliSessionRequest,
} from "./CliContracts";
import type { CliGitHubAccess } from "./CliGitHubCredentials";
import type { PicaCodexBundle } from "./PicaCodexBundle";
import type {
  PicaNativeArtifact,
  PicaNativeRunner,
} from "./PicaNativeArtifact";

/** What the isolated ACP worker of one session is started from. */
export interface AcpWorkerParts {
  readonly driver: AcpDriver;
  readonly input: AgentPlanSessionInput;
  readonly mode: AcpPermissionMode;
  readonly launch: AcpLaunch;
  /** The ACP entry point of the connection. */
  readonly adapter: string;
  readonly provider: CliProviderId;
  readonly home: CliHome;
  readonly credentials?: CliCredentialAccess;
  readonly github: CliGitHubAccess | null;
  /** The verified native build of a Pica chat; `null` for every other session. */
  readonly picaNative: PicaNativeArtifact | null;
  /** The prepared Codex bundle of a Pica chat over Codex. */
  readonly picaBundle: PicaCodexBundle | null;
  readonly signal: AbortSignal;
  readonly onLine: CliSessionRequest["onLine"];
}

/** The program a worker runs: the adapter, the native Pica build or the Pica Codex bundle. */
function workerProgram(
  parts: AcpWorkerParts,
): Pick<CliSessionRequest, "file" | "arguments" | "readOnlyFiles"> {
  const { driver, picaBundle, picaNative, adapter } = parts;
  const driverArguments =
    driver.launchArguments?.(parts.home) ?? driver.arguments ?? [];
  if (!picaBundle)
    return {
      file: picaNative?.executable ?? adapter,
      arguments: driverArguments,
    };
  return {
    file: process.execPath,
    arguments: [picaBundle.entry, ...driverArguments],
    readOnlyFiles: [
      picaBundle.directory,
      picaBundle.packageRoot,
      picaBundle.runnerRoot,
      process.execPath,
    ],
  };
}

function workerEnvironment(
  parts: AcpWorkerParts,
): Readonly<Record<string, string>> {
  const { launch, picaBundle, picaNative, credentials, github, input } = parts;
  return {
    ...launch.environment,
    ...(picaBundle && picaNative
      ? { CODEX_PATH: picaNative.executable, PAGES_PICA_CODEX: "1" }
      : {}),
    ...(picaNative?.runner === "opencode" ? { PAGES_PICA_OPENCODE: "1" } : {}),
    ...credentials?.environmentFor(
      openCodeModelProvider(openCodeAgentModel(input)),
    ),
    ...github?.environment,
  };
}

/**
 * Builds the request of an ACP worker before isolation and limits wrap it.
 * @param parts - The verified pieces of the session start.
 * @returns The request; a Pica bundle and "Lesend" keep the workspace read-only.
 */
export function acpWorkerRequest(parts: AcpWorkerParts): CliSessionRequest {
  const { input, mode, picaBundle } = parts;
  const program = workerProgram(parts);
  const pausesRuntime =
    parts.provider === "codex_cli" &&
    input.resourceContext !== undefined &&
    input.chat === undefined;
  return {
    ...program,
    readOnlyFiles: [
      ...(program.readOnlyFiles ?? []),
      ...(input.chat?.browserStateDirectory
        ? [input.chat.browserStateDirectory]
        : []),
    ],
    provider: parts.provider,
    home: parts.home,
    workingDirectory: input.directory,
    isWorkingDirectoryReadOnly: picaBundle !== null || mode === "read_only",
    credentialDirectory: parts.github?.directory,
    environment: workerEnvironment(parts),
    pausesRuntime,
    isChat: input.chat !== undefined,
    timeoutMs:
      input.options.timeoutMinutes * 60_000 ||
      (pausesRuntime ? CLI_DEFAULT_RUNTIME_MS : 0),
    signal: parts.signal,
    onLine: parts.onLine,
  };
}

/** The MCP servers of a session; a native Pica build reaches no browser server. */
export function acpMcpServers(
  launch: AcpLaunch,
  browser: McpServer | null | undefined,
  picaNative: PicaNativeArtifact | null,
): readonly McpServer[] {
  return browser && !picaNative
    ? [...launch.mcpServers, browser]
    : launch.mcpServers;
}

/** The native Pica build a provider runs; `null` for a provider without one. */
export function picaNativeRunner(
  provider: AcpDriver["provider"],
): PicaNativeRunner | null {
  if (provider === "codex_cli") return "codex";
  if (provider === "opencode") return "opencode";
  return null;
}

/** Keeps the driver's launch variables and the client's confirmed mode in sync. */
export function acpSessionPurpose(
  input: AgentPlanSessionInput,
): AcpSessionPurpose {
  if (input.chat?.isManagedPicaCodex) return "pica_codex";
  return input.chat ? "chat" : (input.purpose ?? "plan");
}

/** Plans the launch of a session with the driver of its runner. */
export function planAcpLaunch(
  driver: AcpDriver,
  input: AgentPlanSessionInput,
  file: string,
  profile: ReturnType<AcpDriver["profile"]>,
): AcpLaunch {
  return driver.plan({
    instanceId: input.instanceId,
    runnerFile: file,
    profile,
    mcp: input.mcp ?? null,
    purpose: acpSessionPurpose(input),
    model: {
      model: openCodeAgentModel(input),
      reasoningEffort: input.agent.reasoningEffort,
    },
  });
}

/** What the ACP session runs; a chat session brings its own MCP bridge and continuation. */
export function acpSessionRequest(
  input: AgentPlanSessionInput,
  launch: AcpLaunch,
): AcpSessionRequest {
  return {
    directory: input.directory,
    prompt: input.prompt,
    ticketInputs: input.ticketInputs,
    readTicketAssets: input.readTicketAssets,
    model: openCodeAgentModel(input),
    modelSupportsImages: input.agent.supportsImages,
    reasoningEffort: input.agent.reasoningEffort,
    mcpServers: input.chat?.mcpServers ?? launch.mcpServers,
    sessionMeta: launch.sessionMeta,
    promptContent: input.promptContent,
    canReplaceMissingSession: input.resourceContext?.sourceRunId !== undefined,
    resumeSessionId:
      input.chat?.resumeSessionId ?? input.resumeSessionId ?? null,
  };
}

/**
 * How the run record describes the isolation of a session, as it really is.
 * @remarks
 * YOLO runs natively. Managed Pica Codex isolates individual commands
 * with its own profile. Other reading sessions use the namespace where
 * available or the read-only profile of their runner.
 */
export function isolationLabel(
  isIsolated: boolean,
  mode: AcpPermissionMode,
  driver: AcpDriver,
  purpose?: AcpSessionPurpose,
): string {
  if (mode === "yolo")
    return "none: native host process with the rights of the account";
  if (purpose === "pica_codex")
    return "Codex permission profile, workspace only";
  if (isIsolated) return "bubblewrap, host read-only";
  return driver.provider === "codex_cli"
    ? "none, the read-only Codex sandbox only"
    : "none, the read-only permission handling of Pages only";
}
