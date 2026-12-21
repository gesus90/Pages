import { PAGES_MCP_SERVER } from "./AcpLaunch";
import {
  approvePermission,
  refusePermission,
  selectPermissionOption,
} from "./AcpPermissions";

import type { RequestPermissionRequest } from "@agentclientprotocol/sdk";
import type { AcpPermissionMode } from "@/definition/AgentConfiguration";
import type {
  AcpConfigStep,
  AcpModelRequest,
  AcpPermissionDecision,
  AcpSessionProfile,
  AcpSessionPurpose,
} from "./AcpDriver";

/** The session mode of the Codex ACP adapter that carries a Pages mode. */
export type CodexAcpSessionMode =
  "read-only" | "agent-full-access" | "permission-profile:pica";

/**
 * How one Pages mode runs in the Codex ACP adapter.
 * @remarks
 * The adapter applies approval policy and sandbox of its session mode to
 * every turn; codex-acp 2.1.1 to 2.x map `read-only` to approval `on-request`
 * with a read-only sandbox and `agent-full-access` to approval `never`
 * without a sandbox of its own. The configuration lies above every
 * configuration file of Codex, so a file cannot widen it.
 */
export interface CodexAcpProfile extends AcpSessionProfile {
  readonly sessionMode: CodexAcpSessionMode;
  /** Codex configuration the adapter applies to the session, passed as `CODEX_CONFIG`. */
  readonly configuration: Readonly<Record<string, unknown>>;
}

// Sign-in and provider stay those of the connection: no API key, no other provider.
const ACCOUNT_CONFIGURATION = {
  cli_auth_credentials_store: "file",
  forced_login_method: "chatgpt",
  model_provider: "openai",
} as const;

const REPORTED_OPTIONS = {
  sessionMode: "mode",
  model: "model",
  reasoningEffort: "reasoning_effort",
} as const;

/**
 * Answers a permission request of the adapter; nobody is asked during a run.
 * @param mode - The mode of the agent.
 * @param request - The request of the adapter.
 * @returns The selected option and whether it refuses.
 * @remarks
 * YOLO approves every request once, so nothing waits for a person and no
 * approval is stored for later runs. "Lesend" refuses every command, file
 * change and additional permission. It only approves calls of MCP tools: the
 * Pages MCP server is the only one a reading session gets, never a server of
 * the host, and its credential allows nothing but reading, so the server
 * refuses every change itself.
 */
export function decideCodexPermission(
  mode: AcpPermissionMode,
  request: RequestPermissionRequest,
): AcpPermissionDecision {
  const isMcpToolCall = request._meta?.is_mcp_tool_approval === true;
  if (mode === "yolo" || isMcpToolCall) return approvePermission(request);
  return refusePermission(request);
}

// The mode first, then the model; the effort comes last because a model change resets it.
function codexSteps(
  sessionMode: CodexAcpSessionMode,
  request: AcpModelRequest,
): readonly AcpConfigStep[] {
  const steps: AcpConfigStep[] = [
    {
      id: REPORTED_OPTIONS.sessionMode,
      value: sessionMode,
      refusal: "plan_permission_mode_unenforceable",
    },
    {
      id: REPORTED_OPTIONS.model,
      value: request.model,
      refusal: "plan_model_unavailable",
    },
  ];
  if (request.reasoningEffort !== null)
    steps.push({
      id: REPORTED_OPTIONS.reasoningEffort,
      value: request.reasoningEffort,
      refusal: "plan_reasoning_unsupported",
    });
  return steps;
}

const READ_ONLY_PROFILE: CodexAcpProfile = {
  mode: "read_only",
  sessionMode: "read-only",
  configuration: {
    ...ACCOUNT_CONFIGURATION,
    web_search: "live",
    // Apps reach accounts outside Pages; a command could bypass the missing write access.
    features: {
      shell_tool: false,
      unified_exec: false,
      apps: false,
      plugins: false,
      multi_agent: false,
    },
  },
  unattended:
    "ACP session mode read-only (approval on-request, sandbox read-only); Pages refuses every request except calls of Pages MCP tools, which the server limits to reading",
  permissions: {
    permissionMode: "read_only",
    approvalPolicy: "on-request, answered by Pages",
    sandbox: "read-only",
    files: "read, host-wide",
    shell: "off",
    web: "search",
    pagesMcp: "read",
    mcpServers: "Pages only",
  },
  reportedOptions: REPORTED_OPTIONS,
  matchesReportedModel: null,
  hasMcpStatusCommand: false,
  isContinuable: true,
  steps: (request) => codexSteps("read-only", request),
  decide: (request) => decideCodexPermission("read_only", request),
};

const YOLO_PROFILE: CodexAcpProfile = {
  mode: "yolo",
  sessionMode: "agent-full-access",
  configuration: {
    ...ACCOUNT_CONFIGURATION,
    web_search: "live",
    // The process already has the login environment of the host; shells keep it whole.
    shell_environment_policy: {
      inherit: "all",
      ignore_default_excludes: true,
      experimental_use_profile: false,
    },
    features: { shell_tool: true, unified_exec: true, apps: true },
  },
  unattended:
    "ACP session mode agent-full-access (approval never, no Codex sandbox) as a native host process; Pages approves any remaining request",
  permissions: {
    permissionMode: "yolo",
    approvalPolicy: "never",
    sandbox: "danger-full-access, no sandbox of Pages",
    files: "read, create, change, delete wherever the account may",
    shell: "on",
    web: "search",
    apps: "on",
    pagesMcp: "every tool of the executor",
    mcpServers: "Pages and the MCP servers of the host",
  },
  reportedOptions: REPORTED_OPTIONS,
  matchesReportedModel: null,
  hasMcpStatusCommand: false,
  isContinuable: true,
  steps: (request) => codexSteps("agent-full-access", request),
  decide: (request) => decideCodexPermission("yolo", request),
};

/** The verified Pages-only build for read-only employees and explicit rollback. */
const CHAT_PROFILE: CodexAcpProfile = {
  mode: "read_only",
  sessionMode: "read-only",
  configuration: {
    ...ACCOUNT_CONFIGURATION,
    web_search: "disabled",
    features: {
      shell_tool: false,
      unified_exec: false,
      view_image: false,
      js_repl: false,
      code_mode: false,
      apps: false,
      plugins: false,
      multi_agent: false,
    },
  },
  unattended:
    "ACP session mode read-only for Pica; Pages refuses unmanaged permission requests",
  permissions: {
    permissionMode: "read_only",
    approvalPolicy: "on-request, answered by Pages",
    sandbox: "read-only",
    files: "none",
    shell: "off",
    web: "off",
    pagesTools: "native Pages tools of the verified Pages build",
  },
  reportedOptions: REPORTED_OPTIONS,
  matchesReportedModel: null,
  hasMcpStatusCommand: false,
  isContinuable: true,
  steps: (request) => codexSteps("read-only", request),
  decide: refusePermission,
};

// A correlated approval can contain only the call ID. The private configuration
// has no other MCP server, and a standalone request can also name its server.
function isBridgeApproval(request: RequestPermissionRequest): boolean {
  if (request._meta?.is_mcp_tool_approval !== true) return false;
  const input = request.toolCall.rawInput;
  if (typeof input !== "object" || input === null) return true;
  return (
    (!("serverName" in input) || input.serverName === PAGES_MCP_SERVER) &&
    (!("server" in input) || input.server === PAGES_MCP_SERVER)
  );
}

function decidePicaPermission(
  request: RequestPermissionRequest,
): AcpPermissionDecision {
  if (isBridgeApproval(request)) {
    const outcome = selectPermissionOption(request, ["allow_once"]);
    if (outcome.outcome === "selected") return { outcome, isDenied: false };
  }
  return {
    outcome: selectPermissionOption(request, ["reject_once"]),
    isDenied: true,
  };
}

const PICA_SANDBOX_PROFILE: CodexAcpProfile = {
  ...READ_ONLY_PROFILE,
  sessionMode: "permission-profile:pica",
  configuration: {
    ...ACCOUNT_CONFIGURATION,
    web_search: "live",
    features: {
      shell_tool: true,
      unified_exec: true,
      apps: false,
      plugins: false,
      hooks: false,
      multi_agent: false,
      js_repl: false,
    },
  },
  unattended:
    "Codex permission profile pica with on-request approval for the Pages bridge only",
  permissions: {
    permissionMode: "permission-profile:pica",
    approvalPolicy: "on-request",
    sandbox: "Codex filesystem allowlist, no shell network",
    files: "write in this turn's workspace only",
    shell: "sandboxed",
    web: "search",
    pagesTools: "Pica bridge with the person's current rights",
    mcpServers: "Pages only",
  },
  isContinuable: false,
  keepsSession: false,
  steps: (request) => codexSteps("permission-profile:pica", request),
  decide: decidePicaPermission,
};

const PICA_ADMIN_PROFILE: CodexAcpProfile = {
  ...YOLO_PROFILE,
  permissions: {
    ...YOLO_PROFILE.permissions,
    pagesTools: "Pica bridge with the person's current rights",
    mcpServers: "Pica bridge",
  },
  isContinuable: false,
  keepsSession: false,
};

/**
 * The group observer: Pica's model on the stock runner in an empty
 * directory, without command, app, plugin or web tool and without any MCP
 * server; Pages refuses every request, so it answers with text alone.
 */
const OBSERVER_PROFILE: CodexAcpProfile = {
  ...READ_ONLY_PROFILE,
  configuration: {
    ...READ_ONLY_PROFILE.configuration,
    web_search: "disabled",
  },
  unattended:
    "ACP session mode read-only for the group observer in an empty directory; no shell, web or MCP tool, and Pages refuses every request",
  permissions: {
    ...READ_ONLY_PROFILE.permissions,
    files: "none",
    web: "off",
    pagesMcp: "none",
  },
  decide: refusePermission,
};

/**
 * The conversation of an agent employee in YOLO: every native tool of Codex
 * as a native host process, like a YOLO plan node, on the stock runner
 * instead of the native Pica build, and the Pages tools of the agent's
 * account over Pica's turn-bound bridge.
 */
const CHAT_FULL_ACCESS_PROFILE: CodexAcpProfile = {
  ...YOLO_PROFILE,
  unattended:
    "ACP session mode agent-full-access (approval never, no Codex sandbox) for an agent employee in YOLO, as a native host process; Pages approves any remaining request",
  permissions: {
    ...YOLO_PROFILE.permissions,
    pagesTools: "Pica bridge with the rights of the agent's account",
    mcpServers: "Pica bridge and the MCP servers of the host",
  },
};

/**
 * The adapter configuration of one Pages mode.
 * @param mode - "Lesend" or "YOLO", as the agent stores it.
 * @param purpose - Managed Pica uses its turn's server-selected mode. The
 * group observer always runs without tools, whatever the mode.
 * @returns Session mode, configuration and the recorded permissions.
 */
export function codexAcpProfile(
  mode: AcpPermissionMode,
  purpose: AcpSessionPurpose = "plan",
): CodexAcpProfile {
  if (purpose === "pica_codex")
    return mode === "yolo" ? PICA_ADMIN_PROFILE : PICA_SANDBOX_PROFILE;
  if (purpose === "chat")
    return mode === "yolo" ? CHAT_FULL_ACCESS_PROFILE : CHAT_PROFILE;
  if (purpose === "observer") return OBSERVER_PROFILE;
  return mode === "yolo" ? YOLO_PROFILE : READ_ONLY_PROFILE;
}
