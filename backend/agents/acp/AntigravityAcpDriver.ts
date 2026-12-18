import path from "node:path";

import { RUN_INSTANCE_VARIABLE } from "@/backend/agents/cli/CliProcessScan";

import { PAGES_MCP_SERVER, pagesMcpServers } from "./AcpLaunch";
import { approvePermission, refusePermission } from "./AcpPermissions";
import { requireManagedAntigravityConfiguration } from "./AntigravityConfiguration";
import {
  ANTIGRAVITY_APP_DATA_DIRECTORY,
  ANTIGRAVITY_EFFORT_OPTION,
  ANTIGRAVITY_MCP_DISPATCH_TOOL,
  ANTIGRAVITY_MINIMUM_VERSION,
  antigravityAcpArguments,
  isSupportedAntigravityAcp,
} from "./AntigravityAcpLaunch";

import type { RequestPermissionRequest } from "@agentclientprotocol/sdk";
import type { CliHome } from "@/backend/agents/cli/CliContracts";
import type {
  AcpConfigStep,
  AcpDriver,
  AcpModelRequest,
  AcpPermissionDecision,
  AcpSessionProfile,
} from "./AcpDriver";
import type { AcpPermissionMode } from "@/definition/AgentConfiguration";

/**
 * Only reading and web tools exist in the read-only plan profile, under the
 * names of the earlier and the current releases (`read_file`), and the
 * dispatcher through which the model calls a Pages tool it received on demand.
 */
export const ANTIGRAVITY_READ_TOOLS = [
  "view_file",
  "read_file",
  "list_directory",
  "search_directory",
  "find_file",
  "search_web",
  "read_url_content",
  ANTIGRAVITY_MCP_DISPATCH_TOOL,
] as const;

/** How `agy acp` titles a permission request for a tool of the Pages MCP server. */
const PAGES_TOOL_TITLE_PREFIX = `Run mcp_${PAGES_MCP_SERVER}_`;

/** The field of `read_file` arguments that names the file it reads. */
const READ_PATH_FIELD = "Path";

/** Tool kinds of native tools Pica's session has none of: files, commands, the web and modes. */
const CHAT_REFUSED_KINDS: ReadonlySet<string> = new Set([
  "edit",
  "delete",
  "move",
  "execute",
  "fetch",
  "switch_mode",
]);

const REPORTED_OPTIONS = {
  sessionMode: "mode",
  model: "model",
  reasoningEffort: ANTIGRAVITY_EFFORT_OPTION,
} as const;

// Model and thinking level are selected explicitly, so a remapped value is refused.
function modelSteps(request: AcpModelRequest): AcpConfigStep[] {
  return [
    {
      id: "model",
      value: request.model,
      refusal: "plan_model_unavailable",
      isExplicit: true,
    },
    ...(request.reasoningEffort === null
      ? []
      : [
          {
            id: ANTIGRAVITY_EFFORT_OPTION,
            value: request.reasoningEffort,
            refusal: "plan_reasoning_unsupported" as const,
            isExplicit: true,
          },
        ]),
  ];
}

/**
 * Answers a permission request of Pica's session.
 * @remarks
 * The session has no native tool but `call_mcp_tool` and no MCP server but
 * Pica's turn-bound bridge, so a request can only stand for a call of a Pica
 * tool, directly or through that dispatcher, which Pages authorizes again
 * for the person, the conversation and the running turn.
 * The adapter takes the tool's name from the model's own call, so the name is
 * no proof; a request whose kind belongs to a native tool, such as a file
 * change, a command, a web fetch or a mode switch, is refused whatever it
 * names.
 */
function decideChatPermission(
  request: RequestPermissionRequest,
): AcpPermissionDecision {
  const kind = request.toolCall.kind ?? null;
  return kind !== null && CHAT_REFUSED_KINDS.has(kind)
    ? refusePermission(request)
    : approvePermission(request);
}

/**
 * Pica's Antigravity profile: no native tool but the dispatcher
 * `call_mcp_tool`, only the tools of the Pica bridge, reached as the
 * session's one MCP server.
 */
const CHAT_PROFILE: AcpSessionProfile = {
  mode: "read_only",
  unattended:
    "Official Antigravity ACP; no native tools but the dispatcher of Pica's turn-bound Pages tools, automatic permission decisions",
  permissions: {
    permissionMode: "read_only",
    sessionMode: "default",
    tools: "Pica catalog only, through the turn-bound Pica bridge",
    files: "none",
    shell: "off",
    web: "off",
    mcpServers: "Pica bridge only",
    settings: "Pages isolated context",
  },
  reportedOptions: REPORTED_OPTIONS,
  matchesReportedModel: null,
  hasMcpStatusCommand: false,
  isContinuable: true,
  steps: (request) => [
    ...modelSteps(request),
    {
      id: "mode",
      value: "default",
      refusal: "plan_permission_mode_unenforceable",
    },
  ],
  decide: decideChatPermission,
};

/** Every path a permission request names, in its locations and in its arguments. */
function requestedPaths(request: RequestPermissionRequest): readonly string[] {
  const { locations, rawInput } = request.toolCall;
  const named: unknown =
    typeof rawInput === "object" && rawInput !== null
      ? Reflect.get(rawInput, READ_PATH_FIELD)
      : undefined;
  return [
    ...(locations ?? []).map((location) => location.path),
    ...(typeof named === "string" ? [named] : []),
  ];
}

/**
 * Whether a permission request only reads schemas of the Pages tools.
 * @param request - The request of the adapter.
 * @param schemas - The folder in which `agy acp` keeps the schemas of the
 * Pages MCP server of this connection; `null` when it is unknown.
 * @remarks
 * The model calls a Pages tool it received on demand through
 * `call_mcp_tool` after reading its schema `<app data>/mcp/pages/<tool>.json`.
 * Only a read whose every path lies directly in that folder counts; any
 * other read outside the workspace stays refused.
 */
function isPagesSchemaRead(
  request: RequestPermissionRequest,
  schemas: string | null,
): boolean {
  if (schemas === null || request.toolCall.kind !== "read") return false;
  const paths = requestedPaths(request);
  return (
    paths.length > 0 &&
    paths.every(
      (candidate) =>
        path.isAbsolute(candidate) &&
        path.normalize(candidate) === candidate &&
        path.dirname(candidate) === schemas,
    )
  );
}

/**
 * The folder of the Pages tool schemas in the context of a connection.
 * @param home - The context of the connection; absent where it is unknown.
 */
function pagesSchemaFolder(home: CliHome | undefined): string | null {
  return home
    ? path.join(
        home.config,
        ANTIGRAVITY_APP_DATA_DIRECTORY,
        "mcp",
        PAGES_MCP_SERVER,
      )
    : null;
}

/**
 * Answers a permission request of a read-only plan node.
 * @remarks
 * In `default` mode `agy acp` asks before every call of an MCP tool, including
 * the step's own Pages tools, so refusing everything would leave the node
 * without them. Only a call of a Pages tool, directly or through
 * `call_mcp_tool`, and the read of a Pages tool schema are approved. The
 * reading allowlist does not keep `agy acp` from offering `run_command`, so a
 * native command can reach this decision and is refused like anything else.
 */
function decideReadOnlyPermission(
  request: RequestPermissionRequest,
  schemas: string | null,
): AcpPermissionDecision {
  const { kind, title } = request.toolCall;
  const isPagesTool =
    (kind ?? "other") === "other" &&
    (title ?? "").startsWith(PAGES_TOOL_TITLE_PREFIX);
  return isPagesTool || isPagesSchemaRead(request, schemas)
    ? approvePermission(request)
    : refusePermission(request);
}

// `agy acp` offers the modes default, accept-edits and plan, and refuses `yolo`
// as unknown. A YOLO session therefore runs in `default`, and Pages answers
// every permission request itself with `approvePermission`.
function profile(mode: AcpPermissionMode, home?: CliHome): AcpSessionProfile {
  const schemas = pagesSchemaFolder(home);
  return {
    mode,
    unattended:
      "Official Antigravity ACP; exact selectors and automatic permission decisions",
    permissions: {
      sessionMode: "default",
      files: mode === "yolo" ? "workspace write" : "read only",
      shell: mode === "yolo" ? "on" : "off",
      web: "on",
      mcpServers: "Pages supplied only",
      settings: "Pages isolated context",
    },
    reportedOptions: REPORTED_OPTIONS,
    matchesReportedModel: null,
    hasMcpStatusCommand: false,
    isContinuable: true,
    steps: (request) => [
      ...modelSteps(request),
      {
        id: "mode",
        value: "default",
        refusal: "plan_permission_mode_unenforceable",
      },
    ],
    decide:
      mode === "yolo"
        ? approvePermission
        : (request) => decideReadOnlyPermission(request, schemas),
  };
}

const YOLO_PROFILE = profile("yolo");

/**
 * The conversation of an agent employee with full access: the YOLO profile of
 * a plan node with every native tool inside the bubblewrap isolation, and the
 * Pages tools of the agent's account over Pica's turn-bound bridge.
 */
const CHAT_FULL_ACCESS_PROFILE: AcpSessionProfile = {
  ...YOLO_PROFILE,
  unattended:
    "Official Antigravity ACP for an agent employee with full access, inside the bubblewrap isolation; exact selectors and automatic permission decisions",
  permissions: {
    ...YOLO_PROFILE.permissions,
    pagesTools: "Pica bridge with the rights of the agent's account",
    mcpServers: "Pica bridge only",
  },
};

/**
 * The group observer: no native tool and no MCP server; Pages
 * refuses every request, so it answers with text alone.
 */
const OBSERVER_PROFILE: AcpSessionProfile = {
  ...CHAT_PROFILE,
  unattended:
    "Official Antigravity ACP for the group observer; no native tool, no MCP server, every request refused",
  permissions: {
    ...CHAT_PROFILE.permissions,
    tools: "none",
    mcpServers: "none",
  },
  decide: refusePermission,
};

/** The official `agy acp` entry point, shared with the existing plan session lifecycle. */
export const ANTIGRAVITY_ACP_DRIVER: AcpDriver = {
  provider: "antigravity",
  binary: "agy",
  launchArguments: antigravityAcpArguments,
  supportedVersions: `${ANTIGRAVITY_MINIMUM_VERSION} or later`,
  // `agy acp` leaves `mcpCapabilities` out of its `initialize` answer, yet it
  // connects to an HTTP MCP server named in `session/new` and calls its tools.
  mcpCapabilities: { http: true },
  errors: {
    modeRequired: "plan_permission_mode_unenforceable",
    adapterMissing: "cli_not_found",
    adapterUnsupported: "antigravity_acp_unsupported",
    sessionFailed: "antigravity_acp_session_failed",
  },
  steeringMeta: null,
  // `run_command` hands a command that outlasts `WaitMsBeforeAsync` to the
  // background, and the model may end its prompt while the command runs on.
  runsCommandsInBackground: true,
  isSupportedAdapter: isSupportedAntigravityAcp,
  profile: (mode, purpose, home) => {
    if (purpose === "observer") return OBSERVER_PROFILE;
    if (purpose !== "chat") return profile(mode, home);
    return mode === "yolo" ? CHAT_FULL_ACCESS_PROFILE : CHAT_PROFILE;
  },
  // Pages never asks for the whole Pages server up front (`eagerMcpServers`):
  // `agy acp` would declare every tool and drop each one beyond its
  // customization budget, the largest first, for the whole session. On
  // demand every tool stays reachable; the tools marked with
  // `antigravity/alwaysLoad` are declared directly.
  plan: (specification) => {
    const environment = {
      [RUN_INSTANCE_VARIABLE]: specification.instanceId,
      BROWSER: "/bin/true",
    };
    if (specification.purpose === "observer")
      return {
        environment,
        mcpServers: [],
        sessionMeta: { antigravity: { enabledTools: [] } },
      };
    // Pica's bridge comes with the chat session itself; without full access
    // the only native tool is the dispatcher of the Pages tools.
    if (specification.purpose === "chat")
      return {
        environment,
        mcpServers: [],
        sessionMeta: {
          antigravity:
            specification.profile.mode === "yolo"
              ? {}
              : { enabledTools: [ANTIGRAVITY_MCP_DISPATCH_TOOL] },
        },
      };
    return {
      environment,
      mcpServers: pagesMcpServers(specification.mcp),
      sessionMeta: {
        antigravity:
          specification.profile.mode === "read_only"
            ? { enabledTools: ANTIGRAVITY_READ_TOOLS }
            : {},
      },
    };
  },
  requireManagedConfiguration: requireManagedAntigravityConfiguration,
};
