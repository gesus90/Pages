import { lstat, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { stringify } from "smol-toml";

import { PAGES_MCP_SERVER } from "@/backend/agents/acp/AcpLaunch";
import { AcpSession } from "@/backend/agents/acp/AcpSession";
import { AcpCleanupUnconfirmedError } from "@/backend/error/AcpCleanupUnconfirmedError";
import { AgentError } from "@/backend/error/AgentErrors";
import { pinnedAgentToolDriver } from "@/backend/service/agents/tools/AgentToolSession";

import { prepareClaudePlanSessionHome } from "./ClaudePlanSessionHome";
import {
  acpMcpServers,
  acpSessionPurpose,
  acpSessionRequest,
  isolationLabel,
} from "./CliAcpLaunch";
import { createCliEnvironment } from "./CliEnvironment";
import { nativeHostRequest } from "./CliNativeHost";
import { captureOwnedNamespace } from "./CliOwnedNamespace";
import { jobTemporaryDirectory } from "./CliPlanTemporaryDirectory";

import type {
  AgentPlanSessionInput,
  PlanSessionObserver,
} from "@/backend/agents/AgentPlanExecution";
import type { AcpDriver } from "@/backend/agents/acp/AcpDriver";
import type { AcpLineChannel } from "@/backend/agents/acp/AcpLineChannel";
import type { AcpSessionContext } from "@/backend/agents/acp/AcpSessionContracts";
import type { AcpResourceScheduler } from "@/backend/service/agents/AcpResourceScheduler";
import type { AcpStartLifecycle } from "@/backend/service/agents/resources/AcpStartLifecycle";
import type { AgentToolManagerService } from "@/backend/service/agents/tools/AgentToolManagerService";
import type { AcpNamespaceOwner } from "@/definition/AcpResource";
import type { AcpPermissionMode } from "@/definition/AgentConfiguration";
import type { AgentCredentialStore } from "./AgentCredentialStore";
import type {
  ClaudePlanSessionHome,
  prepareClaudePlanSessionHome as prepareClaudeHomeFn,
} from "./ClaudePlanSessionHome";
import type { planAcpLaunch } from "./CliAcpLaunch";
import type { CliHome, CliSessionRequest } from "./CliContracts";
import type { VerifiedStart } from "./CliSessionChecks";
import type {
  CliGitHubAccess,
  CliGitHubCredentials,
} from "./CliGitHubCredentials";
import type { CliLocator } from "./CliLocator";
import type { CliSessionContainment } from "./CliSessionCloseout";
import type { CliSessionProcess } from "./CliSessionProcess";
import type { acpPicaSupport } from "../acp/AcpPicaSupport";
import type { ClaudeQuotaSink } from "../acp/ClaudeAcpQuota";
import type { PicaCodexBundle } from "./PicaCodexBundle";
import type { PicaNativeArtifact } from "./PicaNativeArtifact";

/** The stop signal and the observer of one session start. */
export interface SessionControl {
  readonly signal: AbortSignal;
  readonly observer: PlanSessionObserver;
  readonly lifecycle?: AcpStartLifecycle;
}

/** A session request, wrapped in its limited unit where the service manager provides one. */
export interface LimitedRequest {
  readonly request: CliSessionRequest;
  /** How the run record describes the limits. */
  readonly label: string;
}

/** Inputs required to construct a running {@link AcpSession} from a spawned worker. */
export interface OpenCliAcpSessionContext {
  readonly child: CliSessionProcess;
  readonly channel: AcpLineChannel;
  readonly driver: AcpDriver;
  readonly input: AgentPlanSessionInput;
  readonly start: VerifiedStart;
  readonly control: SessionControl;
  readonly profile: ReturnType<AcpDriver["profile"]>;
  readonly launch: ReturnType<typeof planAcpLaunch>;
  readonly picaNative: PicaNativeArtifact | null;
  readonly picaBundle: PicaCodexBundle | null;
  readonly picaSupport?: typeof acpPicaSupport;
  readonly isIsolated: boolean;
  readonly mode: AcpPermissionMode;
  readonly limited: LimitedRequest;
  readonly containment: CliSessionContainment;
  readonly github: CliGitHubAccess | null;
  readonly redact: (text: string) => string;
  readonly secure: () => Promise<void>;
  readonly cleanupTemporaryDirectory?: () => Promise<void>;
  readonly releaseTemporaryDirectory?: () => void;
  /** Stores the subscription figures of a Claude session under its connection. */
  readonly claudeQuota?: ClaudeQuotaSink;
}

/**
 * Where a plan session of OpenCode reads the usage of its model steps, and
 * what prices them.
 * @remarks
 * OpenCode keeps its sessions below the connection's own data folder, which
 * Pages passes as `XDG_DATA_HOME`, so the database is the one the started
 * process writes. The price list lies in the data directory, three levels
 * above the provider folder of the connection. A chat reads no step usage.
 */
function openCodeUsageSource(
  context: Pick<OpenCliAcpSessionContext, "driver" | "input" | "start">,
): Pick<
  AcpSessionContext,
  | "openCodeUsagePath"
  | "openCodePricingDirectory"
  | "isFreeModel"
  | "openRouterModelIds"
> {
  const { driver, input, start } = context;
  if (driver.provider !== "opencode" || input.chat) return {};
  return {
    openCodeUsagePath: path.join(start.home.config, "opencode", "opencode.db"),
    openCodePricingDirectory: path.resolve(start.home.config, "../../.."),
    isFreeModel: input.agent.isFree === true,
    openRouterModelIds: input.agent.connection.openRouterModelIds ?? {},
  };
}

/** Builds an {@link AcpSession} over an already connected CLI worker channel. */
export function openCliAcpSession(
  context: OpenCliAcpSessionContext,
): AcpSession {
  const {
    child,
    channel,
    driver,
    input,
    start,
    control,
    profile,
    launch,
    picaNative,
    picaBundle,
    isIsolated,
    mode,
    limited,
    containment,
    github,
    redact,
    secure,
    cleanupTemporaryDirectory,
    releaseTemporaryDirectory,
    claudeQuota,
  } = context;
  const isolation = isolationLabel(
    isIsolated,
    mode,
    driver,
    acpSessionPurpose(input),
  );
  return new AcpSession(child, channel.stream, {
    instanceId: input.instanceId,
    // Only the legacy bundles report a different version from the managed pair.
    driver: pinnedAgentToolDriver(
      driver,
      picaBundle?.version ?? picaNative?.version ?? start.adapterVersion,
    ),
    profile,
    request: acpSessionRequest(input, {
      ...launch,
      mcpServers: acpMcpServers(launch, start.browser, picaNative),
    }),
    observer: control.observer,
    signal: control.signal,
    isolation: `${isolation}; ${limited.label}`,
    containment,
    github: github?.status,
    redact,
    secure,
    cleanupAdapter: picaBundle?.cleanup,
    cleanupTemporaryDirectory,
    releaseTemporaryDirectory,
    listener: input.chat?.listener ?? input.journal,
    openCodeDataHome:
      driver.provider === "opencode" ? start.home.config : undefined,
    ...openCodeUsageSource(context),
    antigravityDataHome:
      driver.provider === "antigravity" && !input.chat
        ? start.home.config
        : undefined,
    picaSupport: context.picaSupport,
    codexHome:
      driver.provider === "codex_cli" && !input.chat
        ? start.home.config
        : undefined,
    notificationHandled: () => channel.acknowledge(),
    acceptsTurnInput: input.chat === undefined,
    claudeQuota,
  });
}

function requirePicaBridge(input: AgentPlanSessionInput): void {
  const servers = input.chat?.mcpServers;
  const server = servers?.[0];
  if (
    servers?.length !== 1 ||
    !server ||
    !("type" in server) ||
    server.type !== "http" ||
    server.name !== PAGES_MCP_SERVER ||
    !server.headers.some(
      (header) => header.name === "Authorization" && header.value,
    )
  )
    throw new AgentError("plan_mcp_unavailable");
}

function isWithin(directory: string, file: string): boolean {
  return file === directory || file.startsWith(`${directory}${path.sep}`);
}

/** Ensures neither the private profile nor the connection can be reached through a grant. */
async function requireSeparateDirectories(
  grants: readonly string[],
  home: CliHome,
  connection: CliHome,
): Promise<void> {
  const login = path.join(connection.config, "auth.json");
  if (!(await lstat(login)).isFile()) throw new AgentError("cli_not_logged_in");
  const privatePaths = await Promise.all([
    realpath(home.root),
    realpath(login),
  ]);
  for (const grant of grants) {
    if (
      grant === path.parse(grant).root ||
      (await realpath(grant)) !== grant ||
      privatePaths.some((file) => isWithin(grant, file))
    )
      throw new AgentError("plan_permission_mode_unenforceable");
  }
}

/**
 * Gives Codex only the chosen connection's login in a fresh home owned by
 * the job cleanup. A link lets the CLI refresh its file-backed login in place.
 * The shell receives no grant for either end of the link.
 */
export async function managedPicaCodexWorker(
  worker: CliSessionRequest,
  input: AgentPlanSessionInput,
  start: VerifiedStart,
): Promise<CliSessionRequest> {
  const { picaCodexReleases, host } = start;
  if (
    !picaCodexReleases ||
    worker.provider !== "codex_cli" ||
    process.platform !== "linux" ||
    Boolean(host) !== (input.options.access === "yolo")
  )
    throw new AgentError("plan_permission_mode_unenforceable");
  requirePicaBridge(input);
  const root = jobTemporaryDirectory(input.instanceId);
  const home: CliHome = {
    root,
    config: path.join(root, "codex"),
    home: path.join(root, "home"),
    work: input.directory,
  };
  const [cli, adapter] = picaCodexReleases;
  await requireSeparateDirectories(
    [cli, adapter, input.directory],
    home,
    start.home,
  );
  await mkdir(home.config, { mode: 0o700 });
  await mkdir(home.home, { mode: 0o700 });
  await symlink(
    path.join(start.home.config, "auth.json"),
    path.join(home.config, "auth.json"),
  );
  const filesystem = {
    ":minimal": "read",
    [cli]: "read",
    [adapter]: "read",
    [input.directory]: "write",
  };
  const configuration = host
    ? { web_search: "live" }
    : {
        default_permissions: "pica",
        approval_policy: "on-request",
        approvals_reviewer: "user",
        web_search: "live",
        permissions: { pica: { filesystem } },
        shell_environment_policy: {
          inherit: "none",
          set: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: home.home },
        },
      };
  await writeFile(
    path.join(home.config, "config.toml"),
    stringify(configuration),
    { mode: 0o600, flag: "wx" },
  );
  const request = { ...worker, home, isWorkingDirectoryReadOnly: false };
  if (host) return nativeHostRequest(request, host);
  return {
    ...request,
    hostEnvironment: createCliEnvironment(
      home,
      worker.provider,
      worker.file,
      {},
    ),
  };
}

/** Prepares the native extensions of a chat runner that still needs them. */
export async function preparePicaChat(
  parts: {
    readonly driver: AcpDriver;
    readonly input: AgentPlanSessionInput;
    readonly start: VerifiedStart;
    readonly launch: ReturnType<typeof planAcpLaunch>;
    readonly profile: ReturnType<AcpDriver["profile"]>;
    readonly adapter: string;
  },
  tools?: Pick<AgentToolManagerService, "directory" | "retained">,
): Promise<
  Pick<OpenCliAcpSessionContext, "picaNative" | "picaBundle" | "picaSupport">
> {
  return preparePicaSession({
    driver: parts.driver,
    input: parts.input,
    launch: parts.launch,
    profile: parts.profile,
    tools,
    adapter: parts.adapter,
    adapterVersion: parts.start.adapterVersion,
  });
}

/** A Claude plan session keeps its transcripts in a home of its own, so a retry resumes it and no other run reads it. */
export async function prepareScopedClaudeHome(
  driver: AcpDriver,
  input: AgentPlanSessionInput,
  start: VerifiedStart,
  claudeHome?: typeof prepareClaudeHomeFn,
): Promise<ClaudePlanSessionHome | null> {
  // An observer session keeps no transcript, so it needs no home of a plan run.
  if (
    driver.provider !== "claude_code" ||
    input.chat ||
    input.purpose === "observer"
  )
    return null;
  const prepare = claudeHome ?? prepareClaudePlanSessionHome;
  return prepare(start.home, {
    planId: input.resourceContext?.planId ?? "",
    runId: input.resourceContext?.runId ?? "",
    scopeId:
      input.resourceContext?.sessionScopeId ??
      input.resourceContext?.stepId ??
      "",
    sourceRunId: input.resourceContext?.sourceRunId,
  });
}

/**
 * Persists the identity of the process frame before the first ACP request.
 *
 * @remarks
 * The directly spawned process is the namespace init or, for a session
 * without a namespace such as every native YOLO session, the client of its
 * worker unit, whose control group holds every child and MCP server.
 * Its PID, start, owner and boot together with the unit
 * name let a later check prove the end of exactly this instance and let its
 * lease leave `spawning`.
 */
export async function registerAcpNamespace(options: {
  readonly resources: AcpResourceScheduler | undefined;
  readonly input: AgentPlanSessionInput;
  readonly processId: number | null;
  readonly request: CliSessionRequest;
  readonly containment: CliSessionContainment;
}): Promise<AcpNamespaceOwner | undefined> {
  const { resources, input, processId, request, containment } = options;
  if (containment === "none") return undefined;
  // A spawn that failed has no process; the unit frame still confirms its closeout.
  if (!processId && containment === "worker_unit") return undefined;
  if (!processId) throw new AcpCleanupUnconfirmedError();
  const identity = await captureOwnedNamespace(processId);
  const namespace = request.unit
    ? { ...identity, unit: request.unit.name }
    : identity;
  await resources?.registerNamespace(input.instanceId, namespace);
  return namespace;
}

/** Prepares scoped GitHub CLI credentials and optional git bridge access for an ACP worker. */
export async function prepareCliGitHubAccess(
  dependencies: {
    readonly github?: Pick<CliGitHubCredentials, "prepare">;
    readonly locator: Pick<CliLocator, "locate">;
  },
  input: AgentPlanSessionInput,
  start: VerifiedStart,
  mode: AcpPermissionMode,
): Promise<CliGitHubAccess | null> {
  if (!dependencies.github || input.chat?.isManagedPicaCodex) return null;
  const access =
    mode === "yolo" && input.github
      ? await input.github()
      : ({
          status: "unavailable",
          reason:
            mode === "read_only"
              ? "read-only session"
              : "no authorized project connection",
        } as const);
  const gh =
    access.status === "available"
      ? (await dependencies.locator.locate("gh")).path
      : null;
  return dependencies.github.prepare({
    instanceId: input.instanceId,
    access,
    gh,
    bridge: mode === "yolo" ? await input.gitBridge?.() : undefined,
    searchPath: createCliEnvironment(
      start.home,
      start.provider,
      start.adapter ?? start.file,
    ).PATH,
  });
}

/** Cleans up temporary GitHub credentials and secures CLI credential storage after an ACP session. */
export async function secureCliAcpAccess(
  store: Pick<AgentCredentialStore, "secure">,
  input: AgentPlanSessionInput,
  start: VerifiedStart,
  github: CliGitHubAccess | null,
): Promise<void> {
  try {
    await github?.cleanup();
  } finally {
    await store.secure(input.agent.connection.id, start.provider);
  }
}

/** Loads chat-only native extensions on demand; plan sessions never import them. */
export async function preparePicaSession(options: {
  readonly driver: AcpDriver;
  readonly input: AgentPlanSessionInput;
  readonly launch: ReturnType<typeof planAcpLaunch>;
  readonly profile: ReturnType<AcpDriver["profile"]>;
  readonly tools?: Pick<AgentToolManagerService, "directory" | "retained">;
  readonly adapter: string;
  readonly adapterVersion?: string | null;
}): Promise<
  Pick<OpenCliAcpSessionContext, "picaNative" | "picaBundle" | "picaSupport">
> {
  if (!options.input.chat || options.input.chat.isManagedPicaCodex)
    return { picaNative: null, picaBundle: null };
  const pica = await import("./CliPicaSessionSetup");
  const picaNative = pica.selectPicaNativeArtifact({
    ...options,
    toolsDirectory: options.tools?.directory,
  });
  return {
    picaNative,
    picaBundle: await pica.picaCodexBundle(
      picaNative,
      options.input.directory,
      {
        file: options.adapter,
        version: options.adapterVersion,
        retained: () =>
          options.tools?.retained("codex_acp") ?? Promise.resolve(null),
      },
    ),
    picaSupport: pica.acpPicaSupport,
  };
}
