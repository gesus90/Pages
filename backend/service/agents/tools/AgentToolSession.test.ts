import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { logEvent } from "@/backend/logging/Logger";

import { providerToolIds } from "./AgentToolRegistry";
import { AgentToolReadinessError } from "./AgentToolReadinessError";
import {
  agentToolAdapterVersion,
  agentToolFailureEvents,
  observeAgentToolSession,
  pinnedAgentToolDriver,
  prepareAgentToolSession,
  superviseAgentToolSession,
} from "./AgentToolSession";

import type * as Registry from "./AgentToolRegistry";
import type {
  AgentPlanSessionInput,
  PlanSession,
  PlanSessionClosed,
  PlanSessionObserver,
} from "@/backend/agents/AgentPlanExecution";
import type { AcpDriver } from "@/backend/agents/acp/AcpDriver";
import type { AgentToolId } from "@/definition/AgentTools";
import type { AgentToolLocation } from "./AgentToolContracts";
import type { AgentToolManagerService } from "./AgentToolManagerService";

const fileSystem = vi.hoisted(() => ({ access: vi.fn() }));

vi.mock("node:fs/promises", () => ({ access: fileSystem.access }));
vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));
vi.mock("./AgentToolRegistry", async () => {
  const actual = await vi.importActual<typeof Registry>("./AgentToolRegistry");
  return { ...actual, providerToolIds: vi.fn(actual.providerToolIds) };
});

const LOCATIONS: ReadonlyMap<AgentToolId, AgentToolLocation> = new Map([
  [
    "codex",
    { file: "/codex", source: "managed", release: null, version: "1.0.0" },
  ],
]);

interface Doubles {
  readonly manager: AgentToolManagerService;
  readonly ensureReady: ReturnType<
    typeof vi.fn<AgentToolManagerService["ensureReady"]>
  >;
  readonly release: ReturnType<typeof vi.fn>;
  readonly identify: ReturnType<typeof vi.fn>;
}

function doubles(): Doubles {
  const ensureReady = vi
    .fn<AgentToolManagerService["ensureReady"]>()
    .mockResolvedValue(LOCATIONS);
  const release = vi.fn();
  const identify = vi.fn();
  const manager = {
    ensureReady,
    supervisor: { release, identify },
  } as unknown as AgentToolManagerService;
  return { manager, ensureReady, release, identify };
}

function request(
  overrides: {
    provider?: string;
    options?: Record<string, unknown>;
    chat?: boolean;
    beforeStart?: () => Promise<void>;
  } = {},
): AgentPlanSessionInput {
  return {
    agent: { connection: { provider: overrides.provider ?? "codex_cli" } },
    options: overrides.options ?? { access: "yolo" },
    chat: overrides.chat,
    directory: "/work",
    instanceId: "instance",
    beforeStart: overrides.beforeStart,
  } as unknown as AgentPlanSessionInput;
}

async function failureOf(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error: unknown) {
    return error;
  }
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  fileSystem.access.mockResolvedValue(undefined);
});

describe("prepareAgentToolSession", () => {
  it("returns the locations of the ready tools", async () => {
    const { manager, ensureReady } = doubles();
    const beforeStart = vi.fn().mockResolvedValue(undefined);
    const ready = await prepareAgentToolSession({
      manager,
      request: request({
        beforeStart,
        options: { access: "yolo", browser: true },
      }),
      signal: new AbortController().signal,
    });
    expect(ready).toBe(LOCATIONS);
    expect(beforeStart).toHaveBeenCalledOnce();
    expect(ensureReady).toHaveBeenCalledWith({
      provider: "codex_cli",
      browser: true,
      instanceId: "instance",
      isNative: true,
    });
  });

  it("checks read access only for a read-only session", async () => {
    const { manager } = doubles();
    await prepareAgentToolSession({
      manager,
      request: request({ options: { access: "read_only" } }),
      signal: new AbortController().signal,
    });
    const mode = fileSystem.access.mock.calls[0]?.[1] as number;
    await prepareAgentToolSession({
      manager,
      request: request({ options: { access: "workspace_write" } }),
      signal: new AbortController().signal,
    });
    expect(fileSystem.access.mock.calls[1]?.[1]).not.toBe(mode);
  });
});

describe("prepareAgentToolSession refusals", () => {
  it("refuses a provider without a native runtime", async () => {
    const { manager } = doubles();
    const error = await failureOf(
      prepareAgentToolSession({
        manager,
        request: request({ provider: "openai" }),
        signal: new AbortController().signal,
      }),
    );
    expect(error).toMatchObject({
      tool: "node",
      status: "unsupported",
      diagnostic: "not_installed",
    });
  });

  it("refuses a second provider read as unsupported while waiting", async () => {
    const { manager } = doubles();
    let reads = 0;
    const input = request();
    Object.defineProperty(input.agent.connection, "provider", {
      get: () => (reads++ < 1 ? "codex_cli" : "openai"),
    });
    const error = await failureOf(
      prepareAgentToolSession({
        manager,
        request: input,
        signal: new AbortController().signal,
      }),
    );
    expect(error).toBeInstanceOf(AgentToolReadinessError);
  });

  it("stops at once for an aborted signal", async () => {
    const { manager } = doubles();
    const controller = new AbortController();
    controller.abort();
    const error = await failureOf(
      prepareAgentToolSession({
        manager,
        request: request(),
        signal: controller.signal,
      }),
    );
    expect(error).toBeInstanceOf(AgentPlanCancelledError);
  });

  it("requires write access for the browser of a plan session", async () => {
    const { manager } = doubles();
    const error = await failureOf(
      prepareAgentToolSession({
        manager,
        request: request({ options: { access: "read_only", browser: true } }),
        signal: new AbortController().signal,
      }),
    );
    expect(error).toMatchObject({ diagnostic: "browser_permission_required" });
    const chat = await prepareAgentToolSession({
      manager,
      request: request({
        chat: true,
        options: { access: "read_only", browser: true },
      }),
      signal: new AbortController().signal,
    });
    expect(chat).toBe(LOCATIONS);
  });

  it("reports an unavailable workspace", async () => {
    const { manager } = doubles();
    fileSystem.access.mockRejectedValue(new Error("denied"));
    const error = await failureOf(
      prepareAgentToolSession({
        manager,
        request: request(),
        signal: new AbortController().signal,
      }),
    );
    expect(error).toMatchObject({
      tool: "workspace",
      diagnostic: "workspace_unavailable",
    });
  });
});

describe("prepareAgentToolSession waiting", () => {
  it("cancels when the signal aborts during the wait and releases late results", async () => {
    const { manager, ensureReady, release } = doubles();
    let finish: (
      value: ReadonlyMap<AgentToolId, AgentToolLocation>,
    ) => void = () => undefined;
    ensureReady.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const controller = new AbortController();
    const outcome = failureOf(
      prepareAgentToolSession({
        manager,
        request: request(),
        signal: controller.signal,
      }),
    );
    await vi.waitFor(() => expect(ensureReady).toHaveBeenCalled());
    controller.abort();
    expect(await outcome).toBeInstanceOf(AgentPlanCancelledError);
    finish(LOCATIONS);
    await vi.waitFor(() => expect(release).toHaveBeenCalledWith("instance"));
  });

  it("cancels when the signal aborts before the wait begins", async () => {
    const { manager, ensureReady } = doubles();
    ensureReady.mockReturnValue(new Promise(() => undefined));
    const controller = new AbortController();
    const error = await failureOf(
      prepareAgentToolSession({
        manager,
        request: request({
          beforeStart: () => {
            controller.abort();
            return Promise.resolve();
          },
        }),
        signal: controller.signal,
      }),
    );
    expect(error).toBeInstanceOf(AgentPlanCancelledError);
  });

  it("releases the lease when the signal aborts as the tools become ready", async () => {
    const { manager, ensureReady, release } = doubles();
    const signal = {
      aborted: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    ensureReady.mockImplementation(() =>
      Promise.resolve().then(() => {
        signal.aborted = true;
        return LOCATIONS;
      }),
    );
    const error = await failureOf(
      prepareAgentToolSession({
        manager,
        request: request(),
        signal: signal as unknown as AbortSignal,
      }),
    );
    expect(error).toBeInstanceOf(AgentPlanCancelledError);
    expect(release).toHaveBeenCalledWith("instance");
  });

  it("logs a readiness refusal and rethrows other failures silently", async () => {
    const { manager, ensureReady } = doubles();
    const refusal = new AgentToolReadinessError(
      "codex",
      "failed",
      "not_installed",
    );
    ensureReady.mockRejectedValueOnce(refusal);
    const signal = new AbortController().signal;
    expect(
      await failureOf(
        prepareAgentToolSession({ manager, request: request(), signal }),
      ),
    ).toBe(refusal);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "agent.tool.readiness_failed" }),
    );
    vi.mocked(logEvent).mockClear();
    const other = new Error("boom");
    ensureReady.mockRejectedValueOnce(other);
    expect(
      await failureOf(
        prepareAgentToolSession({ manager, request: request(), signal }),
      ),
    ).toBe(other);
    expect(logEvent).not.toHaveBeenCalled();
  });
});

describe("observeAgentToolSession", () => {
  it("records the process and session before forwarding", () => {
    const { manager, identify } = doubles();
    const observer = {
      started: vi.fn(),
      identified: vi.fn(),
    } as unknown as PlanSessionObserver;
    const wrapped = observeAgentToolSession(manager, "instance", observer);
    const details: Parameters<PlanSessionObserver["started"]>[0] = {
      mode: "one_shot",
      processId: 7,
      startedAt: "now",
      arguments: [],
      unattended: "yes",
    };
    wrapped.started(details);
    wrapped.identified("session");
    expect(identify).toHaveBeenCalledWith("instance", { processId: 7 });
    expect(identify).toHaveBeenCalledWith("instance", { sessionId: "session" });
    expect(observer.started).toHaveBeenCalledWith(details);
    expect(observer.identified).toHaveBeenCalledWith("session");
  });
});

describe("superviseAgentToolSession", () => {
  const closed = (isConfirmed: boolean): PlanSessionClosed => ({
    exit: null,
    endedAt: "now",
    leftovers: 0,
    isConfirmed,
  });

  it("keeps only the operations the session offers", () => {
    const { manager } = doubles();
    const minimal = {
      turn: Promise.resolve(),
      close: vi.fn(),
    } as unknown as PlanSession;
    const wrapped = superviseAgentToolSession(manager, "instance", minimal);
    for (const name of [
      "next",
      "steer",
      "interrupt",
      "suspend",
      "resume",
      "cancelTool",
    ])
      expect(name in wrapped).toBe(false);
  });

  it("binds every optional operation and releases after a confirmed close", async () => {
    const { manager, release } = doubles();
    const full = {
      turn: Promise.resolve(),
      terminated: Promise.resolve(),
      next: vi.fn().mockResolvedValue("next"),
      steer: vi.fn(),
      interrupt: vi.fn(),
      suspend: vi.fn(),
      resume: vi.fn(),
      cancelTool: vi.fn(),
      close: vi.fn().mockResolvedValue(closed(true)),
    } as unknown as PlanSession;
    const wrapped = superviseAgentToolSession(manager, "instance", full);
    const placeholder: unknown = {};
    await wrapped.next?.(
      placeholder as never,
      new AbortController().signal,
      placeholder as never,
    );
    expect(full.next).toHaveBeenCalled();
    for (const name of [
      "steer",
      "interrupt",
      "suspend",
      "resume",
      "cancelTool",
    ] as const)
      expect(typeof wrapped[name]).toBe("function");
    await wrapped.close();
    expect(release).toHaveBeenCalledWith("instance");
  });

  it("keeps the lease after an unconfirmed close", async () => {
    const { manager, release } = doubles();
    const session = {
      turn: Promise.resolve(),
      close: vi.fn().mockResolvedValue(closed(false)),
    } as unknown as PlanSession;
    await superviseAgentToolSession(manager, "instance", session).close();
    expect(release).not.toHaveBeenCalled();
  });
});

describe("agentToolFailureEvents", () => {
  it("appends the refusal of a readiness error", () => {
    const error = new AgentToolReadinessError(
      "codex",
      "failed",
      "not_installed",
    );
    expect(agentToolFailureEvents(error, ["a"])).toEqual([
      "a",
      "tool codex: failed; not_installed",
    ]);
    expect(agentToolFailureEvents(new Error("x"), ["a"])).toEqual(["a"]);
  });
});

describe("pinnedAgentToolDriver", () => {
  const driver = {
    supportedVersions: "any",
    isSupportedAdapter: vi.fn().mockReturnValue(true),
  } as unknown as AcpDriver;

  it("keeps the driver without a version", () => {
    expect(pinnedAgentToolDriver(driver, null)).toBe(driver);
    expect(pinnedAgentToolDriver(driver, undefined)).toBe(driver);
  });

  it("accepts only the pinned adapter version", () => {
    const pinned = pinnedAgentToolDriver(driver, "2.0.0");
    expect(pinned.supportedVersions).toBe("2.0.0");
    expect(pinned.isSupportedAdapter({ name: "a", version: "2.0.0" })).toBe(
      true,
    );
    expect(pinned.isSupportedAdapter({ name: "a", version: "2.0.1" })).toBe(
      false,
    );
  });
});

describe("agentToolAdapterVersion", () => {
  it("reads the version of the provider's adapter", () => {
    const locations = new Map<AgentToolId, AgentToolLocation>([
      [
        "codex_acp",
        { file: "/a", source: "managed", release: null, version: "2.2.2" },
      ],
      [
        "claude_acp",
        { file: "/b", source: "managed", release: null, version: null },
      ],
    ]);
    expect(agentToolAdapterVersion("codex_cli", locations)).toBe("2.2.2");
    expect(agentToolAdapterVersion("claude_code", locations)).toBeNull();
    expect(agentToolAdapterVersion("antigravity", locations)).toBeNull();
    expect(agentToolAdapterVersion("codex_cli", undefined)).toBeNull();
    vi.mocked(providerToolIds).mockReturnValueOnce([]);
    expect(agentToolAdapterVersion("codex_cli", locations)).toBeNull();
  });
});
