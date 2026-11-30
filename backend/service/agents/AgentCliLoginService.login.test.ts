import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN,
  SHARED_HOME,
  cliRecord,
  createHarness,
  pendingProcess,
} from "./AgentCliLoginTestFixture";

import type { CliProcessResult } from "@/backend/agents/cli/CliContracts";
import type { CliLoginView } from "@/definition/AgentConnection";
import type { Harness } from "./AgentCliLoginTestFixture";

vi.mock(import("@/backend/logging/Logger"), async (importOriginal) => ({
  ...(await importOriginal()),
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
}));
vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: async (
    ...[, work]: readonly [string, () => Promise<unknown>]
  ) => work(),
}));

const EXITED: CliProcessResult = {
  exitCode: 0,
  stdout: "",
  stderr: "",
  errorCode: null,
};

let harness = createHarness();

beforeEach(() => {
  harness = createHarness();
  harness.adapter.startLogin.mockImplementation(() => ({
    ...pendingProcess().process,
    completed: Promise.resolve(EXITED),
  }));
});

afterEach(async () => {
  vi.useRealTimers();
  await harness.service.shutdown();
});

async function endOf(target: Harness): Promise<CliLoginView | null> {
  await vi.waitFor(async () => {
    const view = await target.service.read(ADMIN, "c1");
    expect(["succeeded", "failed", "expired", "cancelled"]).toContain(
      view?.state,
    );
  });
  return target.service.read(ADMIN, "c1");
}

/** Cancels the running login from inside one of its steps. */
async function cancelNow(target: Harness): Promise<void> {
  void target.service.cancel(ADMIN, "c1");
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function runLogin(target: Harness): Promise<CliLoginView | null> {
  await target.service.start(ADMIN, "c1");
  return endOf(target);
}

describe("starting a login", () => {
  it("refuses an operator-bound account and frees the lock", async () => {
    harness.store.isBound.mockReturnValue(true);
    await expect(harness.service.start(ADMIN, "c1")).rejects.toMatchObject({
      code: "antigravity_configuration_unmanaged",
    });
    expect(() => harness.operations.acquire("c1", "write")()).not.toThrow();
  });

  it("refuses a connection that does not exist", async () => {
    harness.find.mockResolvedValue(null);
    await expect(harness.service.start(ADMIN, "c1")).rejects.toMatchObject({
      code: "connection_not_found",
    });
  });

  it("refuses to start while the server shuts down", async () => {
    harness.runtime.loginAdapter.mockImplementation(async () => {
      void harness.service.shutdown();
      return harness.loginAdapter;
    });
    await expect(harness.service.start(ADMIN, "c1")).rejects.toMatchObject({
      code: "login_limit_reached",
    });
  });

  it("allows only three logins at a time", async () => {
    harness.adapter.startLogin.mockImplementation(
      () => pendingProcess().process,
    );
    for (const id of ["c1", "c2", "c3"]) await harness.service.start(ADMIN, id);
    await expect(harness.service.start(ADMIN, "c4")).rejects.toMatchObject({
      code: "login_limit_reached",
    });
    expect(() => harness.operations.acquire("c4", "write")()).not.toThrow();
  });
});

describe("expiry", () => {
  async function expireAfter(
    provider: "codex_cli" | "claude_code",
    milliseconds: number,
  ): Promise<void> {
    vi.useFakeTimers();
    harness.find.mockResolvedValue(cliRecord({ provider }));
    harness.adapter.startLogin.mockImplementation(
      () => pendingProcess().process,
    );
    await harness.service.start(ADMIN, "c1");
    await vi.advanceTimersByTimeAsync(milliseconds);
  }

  it("ends a Claude Code login when its time is up", async () => {
    await expireAfter("claude_code", 600_000);
    await expect(harness.service.read(ADMIN, "c1")).resolves.toMatchObject({
      state: "expired",
      errorCode: "login_expired",
    });
  });

  it("keeps a Codex device code a little longer than it is shown", async () => {
    await expireAfter("codex_cli", 900_000);
    await expect(harness.service.read(ADMIN, "c1")).resolves.toMatchObject({
      state: "starting",
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(harness.service.read(ADMIN, "c1")).resolves.toMatchObject({
      state: "expired",
    });
  });
});

describe("a successful login", () => {
  it("adopts the staged account after confirming it twice", async () => {
    await expect(runLogin(harness)).resolves.toMatchObject({
      state: "succeeded",
    });
    expect(harness.adapter.readStatus).toHaveBeenCalledTimes(2);
    expect(harness.store.adoptLogin).toHaveBeenCalledTimes(1);
    expect(harness.store.secure).toHaveBeenCalledTimes(1);
    expect(harness.setCliAccount).toHaveBeenCalledTimes(1);
    expect(harness.setCliAccount).toHaveBeenCalledWith(
      "c1",
      expect.objectContaining({ label: "label" }),
      "admin",
    );
    expect(harness.loadAfterAccess).toHaveBeenCalledWith("c1");
    expect(harness.store.discardLogin).toHaveBeenCalledTimes(1);
  });

  it("signs the account out first when it logs in in place", async () => {
    harness.store.loginPaths.mockReturnValue(SHARED_HOME);
    await expect(runLogin(harness)).resolves.toMatchObject({
      state: "succeeded",
    });
    expect(harness.setCliAccount).toHaveBeenNthCalledWith(
      1,
      "c1",
      { loggedInAt: null, label: null },
      "admin",
    );
    expect(harness.adapter.readStatus).toHaveBeenCalledTimes(1);
  });
});

describe("a failed login", () => {
  it("reports an unusable CLI version", async () => {
    harness.adapter.version.mockResolvedValue({
      ok: false,
      errorCode: "cli_not_found",
      detail: {},
    });
    await expect(runLogin(harness)).resolves.toMatchObject({
      state: "failed",
      errorCode: "cli_not_found",
    });
    expect(harness.adapter.startLogin).not.toHaveBeenCalled();
  });

  it.each([
    { exitCode: 1, errorCode: null },
    { exitCode: null, errorCode: "provider_unreachable" as const },
  ])("maps a failed process through the adapter", async (partial) => {
    harness.adapter.startLogin.mockImplementation(() => ({
      ...pendingProcess().process,
      completed: Promise.resolve({ ...EXITED, ...partial }),
    }));
    harness.adapter.loginError.mockReturnValue("cli_auth_failed");
    await expect(runLogin(harness)).resolves.toMatchObject({
      state: "failed",
      errorCode: "cli_auth_failed",
    });
  });

  it("reports an account that is not confirmed", async () => {
    harness.adapter.readStatus.mockResolvedValue({
      outcome: { ok: false, errorCode: "cli_not_logged_in", detail: {} },
      accountLabel: null,
    });
    await expect(runLogin(harness)).resolves.toMatchObject({
      state: "failed",
      errorCode: "cli_not_logged_in",
    });
    expect(harness.store.adoptLogin).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure as a plain login failure", async () => {
    harness.store.prepareLogin.mockRejectedValue(new Error("disk"));
    await expect(runLogin(harness)).resolves.toMatchObject({
      state: "failed",
      errorCode: "login_failed",
    });
  });

  it("keeps going when the staging folder cannot be removed", async () => {
    harness.store.discardLogin.mockRejectedValue(new Error("busy"));
    await expect(runLogin(harness)).resolves.toMatchObject({
      state: "succeeded",
    });
  });

  it("signs the account out again when the catalog cannot load", async () => {
    harness.loadAfterAccess.mockRejectedValue(new Error("catalog"));
    harness.setCliAccount.mockResolvedValueOnce(undefined);
    harness.setCliAccount.mockRejectedValueOnce(new Error("database"));
    await expect(runLogin(harness)).resolves.toMatchObject({
      state: "failed",
      errorCode: "login_failed",
    });
    expect(harness.setCliAccount).toHaveBeenCalledTimes(2);
    expect(harness.store.adoptLogin).toHaveBeenCalledTimes(1);
  });
});

describe("a cancelled login", () => {
  async function cancelledBy(
    hook: (target: Harness) => void,
  ): Promise<CliLoginView | null> {
    hook(harness);
    return runLogin(harness);
  }

  it("stops before the CLI starts", async () => {
    const view = await cancelledBy((target) => {
      target.adapter.version.mockImplementation(async () => {
        await cancelNow(target);
        return { ok: true, detail: {} };
      });
    });
    expect(view).toMatchObject({ state: "cancelled" });
    expect(harness.adapter.startLogin).not.toHaveBeenCalled();
  });

  it("stops after the staged account was read", async () => {
    const view = await cancelledBy((target) => {
      target.adapter.readStatus.mockImplementation(async () => {
        await cancelNow(target);
        return { outcome: { ok: true, detail: {} }, accountLabel: "label" };
      });
    });
    expect(view).toMatchObject({ state: "cancelled" });
    expect(harness.store.adoptLogin).not.toHaveBeenCalled();
  });

  it("stops after the connection's account was read", async () => {
    const view = await cancelledBy((target) => {
      target.adapter.readStatus.mockImplementationOnce(async () => ({
        outcome: { ok: true, detail: {} },
        accountLabel: "label",
      }));
      target.adapter.readStatus.mockImplementationOnce(async () => {
        await cancelNow(target);
        return { outcome: { ok: true, detail: {} }, accountLabel: "label" };
      });
    });
    expect(view).toMatchObject({ state: "cancelled" });
    expect(harness.store.secure).not.toHaveBeenCalled();
  });

  it("stops after the credentials were secured", async () => {
    const view = await cancelledBy((target) => {
      target.store.secure.mockImplementation(async () => {
        await cancelNow(target);
      });
    });
    expect(view).toMatchObject({ state: "cancelled" });
    expect(harness.setCliAccount).toHaveBeenCalledTimes(1);
    expect(harness.setCliAccount).toHaveBeenCalledWith(
      "c1",
      { loggedInAt: null, label: null },
      "admin",
    );
  });

  it("signs the account out when cancelled after it was recorded", async () => {
    const view = await cancelledBy((target) => {
      target.setCliAccount.mockImplementationOnce(async () => {
        await cancelNow(target);
      });
    });
    expect(view).toMatchObject({ state: "cancelled" });
    expect(harness.setCliAccount).toHaveBeenLastCalledWith(
      "c1",
      { loggedInAt: null, label: null },
      "admin",
    );
    expect(harness.loadAfterAccess).not.toHaveBeenCalled();
  });
});
