import { describe, expect, it, vi } from "vitest";

import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";

import { openScheduledSession } from "./AcpScheduledOpen";
import {
  acpOwner,
  acpRecord,
  sessionDouble,
} from "./AcpAdmissionGroupTestFixture";
import { confirmFailedStart } from "./AcpLeaseProcesses";

import type { Mock } from "vitest";
import type { PlanSession } from "@/backend/agents/AgentPlanExecution";
import type {
  AcpResourceOwner,
  AcpResourceRecord,
  AcpResourceState,
} from "@/definition/AcpResource";
import type { AcpLeaseChecks } from "./AcpLeaseChecks";
import type { AcpOpenRequest } from "./AcpAdmissionRequest";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AcpLeaseProcesses", () => ({
  confirmFailedStart: vi.fn(),
}));

interface OpenSetup {
  readonly host: Parameters<typeof openScheduledSession>[1] & {
    readonly acquire: Mock<
      (
        owner: AcpResourceOwner,
        signal: AbortSignal,
        deadline?: number,
      ) => Promise<void>
    >;
    readonly transition: Mock<
      (id: string, state: AcpResourceState) => Promise<void>
    >;
    readonly cleanup: Mock<
      (
        record: AcpResourceRecord,
        since: string | null,
      ) => Promise<{ readonly remaining: number }>
    >;
    readonly finish: Mock<(id: string, confirmed: boolean) => Promise<boolean>>;
  };
  readonly wrapped: PlanSession;
  readonly active: Map<string, AcpResourceRecord>;
  readonly sessions: Map<string, PlanSession>;
}

function setup(
  options: { closing?: boolean; ended?: boolean } = {},
): OpenSetup {
  const wrapped = sessionDouble();
  const active = new Map<string, AcpResourceRecord>();
  const sessions = new Map<string, PlanSession>();
  const lifecycle = { trackSpawn: vi.fn() };
  const host = {
    shutdown: new AbortController().signal,
    checks: {
      lifecycle: vi.fn(() => lifecycle),
      isStartEnded: vi.fn(() => options.ended ?? false),
    } as unknown as AcpLeaseChecks,
    active,
    sessions,
    isClosing: () => options.closing ?? false,
    acquire: vi.fn(() => Promise.resolve()),
    transition: vi.fn(() => Promise.resolve()),
    wrap: vi.fn(() => wrapped),
    cleanup: vi.fn(() => Promise.resolve({ remaining: 0 })),
    finish: vi.fn(() => Promise.resolve(true)),
  };
  return { host, wrapped, active, sessions };
}

function requestOf(
  start: AcpOpenRequest["start"],
  signal: AbortSignal = new AbortController().signal,
): AcpOpenRequest {
  return { owner: acpOwner("a"), signal, start, deadlineMs: 5 };
}

describe("openScheduledSession", () => {
  it("starts, marks running and registers the wrapped session", async () => {
    const { host, wrapped, sessions } = setup();
    const native = sessionDouble();
    const session = await openScheduledSession(
      requestOf(() => Promise.resolve(native)),
      host,
    );
    expect(session).toBe(wrapped);
    expect(host.transition).toHaveBeenCalledWith("a", "running");
    expect(sessions.get("a")).toBe(wrapped);
    expect(host.acquire).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      5,
    );
  });

  it("settles a start that was cancelled before it began", async () => {
    const { host } = setup();
    vi.mocked(confirmFailedStart).mockImplementationOnce(async (input) => {
      expect(input.isProven).toBe(true);
      return true;
    });
    const start = vi.fn();
    await expect(
      openScheduledSession(requestOf(start, AbortSignal.abort()), host),
    ).rejects.toBeInstanceOf(AgentPlanCancelledError);
    expect(start).not.toHaveBeenCalled();
    expect(host.finish).toHaveBeenCalledWith("a", true);
  });

  it("settles a start refused by a closing scheduler", async () => {
    const { host } = setup({ closing: true });
    vi.mocked(confirmFailedStart).mockResolvedValueOnce(true);
    await expect(
      openScheduledSession(requestOf(vi.fn()), host),
    ).rejects.toBeInstanceOf(AgentPlanCancelledError);
  });

  it("cleans up a failed start through the active record", async () => {
    const { host, active } = setup({ ended: false });
    const record = acpRecord("a");
    active.set("a", record);
    vi.mocked(confirmFailedStart).mockImplementationOnce(async (input) => {
      expect(input.isProven).toBe(false);
      await input.close();
      return false;
    });
    await expect(
      openScheduledSession(
        requestOf(() => Promise.reject(new Error("spawn"))),
        host,
      ),
    ).rejects.toThrow("spawn");
    expect(host.cleanup).toHaveBeenCalledWith(record, record.since);
    expect(host.finish).toHaveBeenCalledWith("a", false);
  });

  it("builds a provisional record when no lease is active", async () => {
    const { host } = setup({ ended: true });
    vi.mocked(confirmFailedStart).mockImplementationOnce(async (input) => {
      expect(input.isProven).toBe(true);
      await input.close();
      return true;
    });
    await expect(
      openScheduledSession(
        requestOf(() => Promise.reject(new Error("spawn"))),
        host,
      ),
    ).rejects.toThrow("spawn");
    expect(host.cleanup).toHaveBeenCalledWith(
      expect.objectContaining({ state: "starting", since: "" }),
      null,
    );
  });
});
