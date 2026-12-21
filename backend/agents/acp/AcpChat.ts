import { logCaughtError } from "@/backend/logging/Logger";

import type { ClaudeUsageObservation } from "@/definition/ClaudeUsage";
import type {
  AgentCapabilities,
  ClientConnection,
  ContentBlock,
  McpServer,
  PromptCapabilities,
  SessionUpdate,
  Usage,
} from "@agentclientprotocol/sdk";
import type { PicaCodexListener } from "./PicaCodexRequests";
import type { OpenCodeMessageUsage } from "@/backend/agents/cli/OpenCodeSessionUsage";
import type { AntigravityPromptCalls } from "./AntigravityNativeUsage";

/**
 * The extension method that adds a prompt to the running turn; codex-acp and
 * claude-agent-acp announce it with `_meta.steering.supported` in `initialize`.
 */
export const ACP_STEERING_METHOD = "_session/steering";

/**
 * What became of a steering prompt.
 * @remarks
 * `injected` joined the running turn, `startedNewTurn` means the adapter found
 * no running turn and started one of its own, `promptRequired` means it found
 * none and left the prompt to Pages, which sends it as a turn of its own,
 * `failed` is the adapter's own refusal or a lost request, and `inactive`
 * means Pages did not send it because no prompt of the session was running.
 */
export type AcpSteerOutcome =
  "injected" | "startedNewTurn" | "promptRequired" | "failed" | "inactive";

/** Prompt blocks resolved right before a prompt, checked against what the adapter negotiated. */
export type AcpPromptContent = (
  capabilities: PromptCapabilities | null | undefined,
) => Promise<readonly ContentBlock[]>;

/** Receives what the adapter reports while a chat session runs; it must not throw. */
export interface AcpSessionListener {
  /** Private native-tool callbacks for a Pica Codex session. */
  readonly picaCodex?: PicaCodexListener;
  /**
   * The path of the Pages helper this turn of a Claude Code chat may run, or
   * `null` between turns; its presence makes Pages decide every permission request.
   */
  readonly picaHelper?: () => string | null;
  /** Checks the live process and ACP transport without sending an adapter request. */
  readonly connected?: (isAlive: () => boolean) => void;
  /** The negotiated steering contract, before a model prompt is sent. */
  readonly initialized?: (
    canSteer: boolean,
    capabilities: PromptCapabilities | null | undefined,
  ) => void;
  /** The capabilities the adapter announced in `initialize`, such as resuming a session. */
  readonly announced?: (
    capabilities: AgentCapabilities | null | undefined,
  ) => void;
  readonly update: (update: SessionUpdate) => void;
  /** Sanitized accounting observations of Claude plan sessions only. */
  readonly claudeUsage?: (observation: ClaudeUsageObservation) => void;
  /** Native OpenCode message usage, including descendants, after a session update. */
  readonly openCodeMessages?: (
    messages: readonly OpenCodeMessageUsage[],
    pricingDirectory: string,
    freeModelId: string | null,
    mapping: Readonly<Record<string, string>>,
  ) => void;
  /**
   * The token usage the adapter returned with a prompt, or `null` without one;
   * `isContinued` marks a prompt a person's input cut short, whose turn goes on.
   */
  readonly prompted: (
    usage: Usage | null,
    isContinued?: boolean,
    nativeSessionId?: string,
  ) => void;
  /** Synchronizes completed native OpenCode messages after each usage report. */
  readonly nativeUsage?: (sessionId: string, dataHome: string) => Promise<void>;
  /** The summed model calls of the running Antigravity prompt, read from its conversation store while it runs. */
  readonly antigravityCalls?: (calls: AntigravityPromptCalls) => void;
  /** The connection to the adapter ended, for example because its process exited. */
  readonly closed: () => void;
  /** Waits for the journal writes caused by the last notification. */
  readonly drained?: () => Promise<void>;
}

/** What a chat session adds to a plan session: its MCP bridge, its continuation and its updates. */
export interface AcpChatOptions {
  /** Only Pica's turn-scoped Codex session uses the managed pair with a private profile. */
  readonly isManagedPicaCodex?: boolean;
  /**
   * The only MCP servers of the session, in place of the Pages MCP process of
   * a plan node: Pica's bridge and, for an agent employee in YOLO, the MCP
   * servers configured on the host.
   */
  readonly mcpServers?: readonly McpServer[];
  /** Private own-account runtime mount for Playwright; never the working folder. */
  readonly browserStateDirectory?: string;
  /** The protocol session to continue with `session/resume`; `null` starts a new one. */
  readonly resumeSessionId: string | null;
  readonly listener: AcpSessionListener;
}

/**
 * Sends a steer through the steering extension an adapter announced.
 * @param agent - The ACP connection of the session.
 * @param steer - The session, the prompt blocks and the driver's extension meta.
 * @returns What became of the steer; `failed` when the adapter refused it or the connection is gone.
 */
export async function requestAcpSteer(
  agent: Pick<ClientConnection["agent"], "request">,
  steer: {
    readonly sessionId: string;
    readonly prompt: readonly ContentBlock[];
    readonly meta: Readonly<Record<string, unknown>> | null;
  },
): Promise<AcpSteerOutcome> {
  try {
    return readAcpSteerOutcome(
      await agent.request(ACP_STEERING_METHOD, {
        sessionId: steer.sessionId,
        prompt: [...steer.prompt],
        ...(steer.meta === null ? {} : { _meta: { ...steer.meta } }),
      }),
    );
  } catch (caughtError: unknown) {
    logCaughtError("AcpChat", caughtError);
    // The adapter refused the steer or the connection is gone; the turn decides the rest.
    return "failed";
  }
}

/**
 * Reads the answer of an adapter to a steering request.
 * @param response - The result of `_session/steering`.
 * @returns The outcome; anything the adapter does not document counts as failed.
 */
export function readAcpSteerOutcome(response: unknown): AcpSteerOutcome {
  if (typeof response !== "object" || response === null) return "failed";
  const outcome: unknown = Reflect.get(response, "outcome");
  return outcome === "injected" ||
    outcome === "startedNewTurn" ||
    outcome === "promptRequired"
    ? outcome
    : "failed";
}

/**
 * Whether the adapter announced steering when it initialized.
 * @param meta - The top-level `_meta` of the `initialize` response.
 * @returns `true` only for `steering.supported: true`; without it Pages never steers.
 */
export function isAcpSteeringSupported(meta: unknown): boolean {
  if (typeof meta !== "object" || meta === null) return false;
  const steering: unknown = Reflect.get(meta, "steering");
  return (
    typeof steering === "object" &&
    steering !== null &&
    Reflect.get(steering, "supported") === true
  );
}
