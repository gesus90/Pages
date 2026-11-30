import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readAntigravityLoopback } from "@/backend/agents/cli/CliLoginParser";
import { deliverAntigravityRedirect } from "@/backend/agents/cli/AntigravityLoginRedirect";

import {
  ADMIN,
  OTHER_ADMIN,
  cliRecord,
  createHarness,
  pendingProcess,
} from "./AgentCliLoginTestFixture";

import type { CliProviderId } from "@/definition/AgentConnection";
import type { Harness, PendingProcess } from "./AgentCliLoginTestFixture";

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
vi.mock("@/backend/agents/cli/CliLoginParser", () => ({
  readAntigravityLoopback: vi.fn(),
}));
vi.mock("@/backend/agents/cli/AntigravityLoginRedirect", () => ({
  readAntigravityRedirect: vi.fn(() => "code=1"),
  deliverAntigravityRedirect: vi.fn(async () => {}),
}));

let harness = createHarness();

beforeEach(() => {
  harness = createHarness();
  vi.mocked(readAntigravityLoopback).mockReturnValue({ port: 1, state: "s" });
  vi.mocked(deliverAntigravityRedirect).mockClear();
});

afterEach(async () => {
  await harness.service.shutdown();
});

async function awaitingLogin(
  target: Harness,
  provider: CliProviderId = "claude_code",
): Promise<PendingProcess> {
  const pending = pendingProcess();
  target.find.mockResolvedValue(cliRecord({ provider }));
  target.adapter.startLogin.mockImplementation((...[, onChallenge]) => {
    target.challenge.show = onChallenge;
    return pending.process;
  });
  await target.service.start(ADMIN, "c1");
  await vi.waitFor(() => {
    expect(target.adapter.startLogin).toHaveBeenCalledTimes(1);
  });
  target.challenge.show({
    verificationUrl: "https://login.example/start",
    userCode: "CODE",
  });
  return pending;
}

describe("tools and state", () => {
  it("lists the located tools for an administrator", async () => {
    harness.locator.list.mockResolvedValue({
      codex_cli: { found: false, path: null },
      claude_code: { found: true, path: "/bin/claude" },
      opencode: { found: false, path: null },
      antigravity: { found: false, path: null },
    });
    await expect(harness.service.tools(ADMIN)).resolves.toMatchObject({
      claude_code: { found: true },
    });
    await expect(
      harness.service.tools({ ...ADMIN, isAdmin: false, mode: "role" }),
    ).rejects.toThrow();
  });

  it("describes the stored state of a CLI connection", async () => {
    const state = await harness.service.describe(
      ADMIN,
      cliRecord({ cliLoggedInAt: "t0", cliAccountLabel: "label" }),
    );
    expect(state).toMatchObject({
      binaryFound: true,
      loggedInAt: "t0",
      accountLabel: "label",
      login: null,
    });
    expect(state).not.toHaveProperty("isOperatorBound");
    expect(state.terminalCommand).toContain("/usr/bin/claude");
  });

  it("marks an operator-bound account and falls back to the binary name", async () => {
    harness.store.isBound.mockReturnValue(true);
    harness.locator.find.mockResolvedValue({ found: false, path: null });
    const state = await harness.service.describe(ADMIN, cliRecord());
    expect(state).toMatchObject({ isOperatorBound: true, binaryFound: false });
    expect(state.terminalCommand).toContain("claude");
  });

  it("refuses an API connection", async () => {
    await expect(
      harness.service.describe(ADMIN, cliRecord({ provider: "openai" })),
    ).rejects.toMatchObject({ code: "provider_invalid" });
    harness.find.mockResolvedValue(cliRecord({ provider: "openai" }));
    await expect(harness.service.read(ADMIN, "c1")).rejects.toMatchObject({
      code: "provider_invalid",
    });
  });
});

describe("storing an OpenCode key", () => {
  const input = { modelProvider: "opencode", apiKey: "secret" };

  beforeEach(() => {
    harness.find.mockResolvedValue(
      cliRecord({ provider: "opencode", cliLoggedInAt: "t0" }),
    );
  });

  it("stores the key and confirms the account", async () => {
    const state = await harness.service.storeKey(ADMIN, "c1", input);
    expect(harness.openCodeCli.storeKey).toHaveBeenCalledWith(
      expect.anything(),
      input,
    );
    expect(harness.invalidate).toHaveBeenCalledWith("c1");
    expect(harness.store.secure).toHaveBeenCalledWith("c1", "opencode");
    expect(harness.setCliAccount).toHaveBeenLastCalledWith(
      "c1",
      expect.objectContaining({ label: "zai" }),
      "admin",
    );
    expect(harness.loadAfterAccess).toHaveBeenCalledWith("c1");
    expect(state.binaryFound).toBe(true);
  });

  it.each(["", "x".repeat(513), "two words", "tab\there"])(
    "rejects a key of the wrong format",
    async (apiKey) => {
      await expect(
        harness.service.storeKey(ADMIN, "c1", { ...input, apiKey }),
      ).rejects.toMatchObject({ code: "api_key_invalid_format" });
    },
  );

  it("rejects an unknown model provider", async () => {
    await expect(
      harness.service.storeKey(ADMIN, "c1", { ...input, modelProvider: "x" }),
    ).rejects.toMatchObject({ code: "provider_invalid" });
  });

  it("rejects a connection of another CLI", async () => {
    harness.find.mockResolvedValue(cliRecord());
    await expect(
      harness.service.storeKey(ADMIN, "c1", input),
    ).rejects.toMatchObject({ code: "provider_invalid" });
  });

  it("stops when the CLI version is not usable", async () => {
    harness.openCodeCli.version.mockResolvedValue({
      ok: false,
      errorCode: "cli_not_found",
      detail: {},
    });
    await expect(
      harness.service.storeKey(ADMIN, "c1", input),
    ).rejects.toMatchObject({ code: "cli_not_found" });
    expect(harness.openCodeCli.storeKey).not.toHaveBeenCalled();
  });

  it("fails when the stored key is not confirmed", async () => {
    harness.openCodeCli.readStatus.mockResolvedValue({
      outcome: { ok: false, errorCode: "provider_auth_failed", detail: {} },
      accountLabel: null,
    });
    await expect(
      harness.service.storeKey(ADMIN, "c1", input),
    ).rejects.toMatchObject({ code: "provider_auth_failed" });
    expect(harness.store.secure).toHaveBeenCalledTimes(1);
  });
});

describe("submitting a code", () => {
  it.each(["", "   ", "x".repeat(4097), "bad\u0007code"])(
    "rejects an invalid code",
    async (code) => {
      await expect(
        harness.service.submitCode(ADMIN, "c1", code),
      ).rejects.toMatchObject({ code: "login_code_invalid" });
    },
  );

  it("rejects a code without a running login", async () => {
    await expect(
      harness.service.submitCode(ADMIN, "c1", "code"),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });

  it("hands the code to the CLI and waits for verification", async () => {
    const pending = await awaitingLogin(harness);
    await harness.service.submitCode(ADMIN, "c1", "the-code");
    expect(pending.write).toHaveBeenCalledWith("the-code");
    await expect(harness.service.read(ADMIN, "c1")).resolves.toMatchObject({
      state: "verifying",
    });
  });

  it("takes a long address for Antigravity", async () => {
    const pending = await awaitingLogin(harness, "antigravity");
    await harness.service.submitCode(ADMIN, "c1", "x".repeat(600));
    expect(pending.write).toHaveBeenCalledTimes(1);
  });

  it("rejects a long code for Claude Code", async () => {
    await awaitingLogin(harness);
    await expect(
      harness.service.submitCode(ADMIN, "c1", "x".repeat(600)),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });

  it("rejects a code for a CLI without code entry", async () => {
    await awaitingLogin(harness, "codex_cli");
    await expect(
      harness.service.submitCode(ADMIN, "c1", "code"),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });

  it("rejects a code from another administrator", async () => {
    await awaitingLogin(harness);
    await expect(
      harness.service.submitCode(OTHER_ADMIN, "c1", "code"),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });

  it("rejects a code before the CLI asks for it", async () => {
    harness.adapter.startLogin.mockReturnValue(pendingProcess().process);
    await harness.service.start(ADMIN, "c1");
    await expect(
      harness.service.submitCode(ADMIN, "c1", "code"),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });

  it("rejects a code the CLI no longer accepts", async () => {
    const pending = await awaitingLogin(harness);
    pending.write.mockReturnValue(false);
    await expect(
      harness.service.submitCode(ADMIN, "c1", "code"),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });
});

describe("submitting a redirect address", () => {
  it("delivers the address once", async () => {
    await awaitingLogin(harness, "antigravity");
    await harness.service.submitRedirect(ADMIN, "c1", "http://127.0.0.1:1/?x");
    expect(deliverAntigravityRedirect).toHaveBeenCalledWith(
      { port: 1, state: "s" },
      "code=1",
      expect.any(AbortSignal),
    );
    await expect(
      harness.service.submitRedirect(ADMIN, "c1", "http://127.0.0.1:1/?x"),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });

  it("rejects an address without a login that accepts one", async () => {
    await expect(
      harness.service.submitRedirect(ADMIN, "c1", "address"),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });

  it("rejects an address when the adapter has no loopback listener", async () => {
    vi.mocked(readAntigravityLoopback).mockReturnValue(null);
    await awaitingLogin(harness, "antigravity");
    await expect(
      harness.service.submitRedirect(ADMIN, "c1", "address"),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });

  it("rejects an address from another administrator or state", async () => {
    await awaitingLogin(harness, "antigravity");
    await expect(
      harness.service.submitRedirect(OTHER_ADMIN, "c1", "address"),
    ).rejects.toMatchObject({ code: "login_not_running" });
    await harness.service.submitCode(ADMIN, "c1", "code");
    await expect(
      harness.service.submitRedirect(ADMIN, "c1", "address"),
    ).rejects.toMatchObject({ code: "login_not_running" });
  });
});

describe("ending a login", () => {
  it("cancels a running login and waits for its end", async () => {
    const pending = await awaitingLogin(harness);
    await harness.service.cancel(ADMIN, "c1");
    expect(pending.cancel).toHaveBeenCalledWith("login_cancelled");
    await expect(harness.service.read(ADMIN, "c1")).resolves.toMatchObject({
      state: "cancelled",
    });
  });

  it("refuses to cancel what is not running", async () => {
    await expect(harness.service.cancel(ADMIN, "c1")).rejects.toMatchObject({
      code: "login_not_running",
    });
    await awaitingLogin(harness);
    await harness.service.cancel(ADMIN, "c1");
    await expect(harness.service.cancel(ADMIN, "c1")).rejects.toMatchObject({
      code: "login_not_running",
    });
  });

  it("shows the challenge to its owner only", async () => {
    await awaitingLogin(harness, "antigravity");
    await expect(harness.service.read(ADMIN, "c1")).resolves.toMatchObject({
      state: "awaiting_user",
      userCode: "CODE",
      canSubmitRedirect: true,
    });
    const foreign = await harness.service.read(OTHER_ADMIN, "c1");
    expect(foreign).not.toHaveProperty("userCode");
  });
});

describe("logout, cleanup and shutdown", () => {
  it("removes the local account", async () => {
    await harness.service.logout(ADMIN, "c1");
    expect(harness.runtime.cleanup).toHaveBeenCalledTimes(1);
    expect(harness.setCliAccount).toHaveBeenCalledWith(
      "c1",
      { loggedInAt: null, label: null },
      "admin",
    );
  });

  it("refuses to log out an operator-bound account", async () => {
    harness.store.isBound.mockReturnValue(true);
    await expect(harness.service.logout(ADMIN, "c1")).rejects.toMatchObject({
      code: "antigravity_configuration_unmanaged",
    });
  });

  it("cleans up for a connection deletion", async () => {
    await harness.service.cleanup(ADMIN, cliRecord());
    expect(harness.runtime.cleanup).toHaveBeenCalledTimes(1);
  });

  it("cancels active logins and the CLI children on shutdown", async () => {
    const pending = await awaitingLogin(harness);
    await harness.service.shutdown();
    expect(pending.cancel).toHaveBeenCalledWith("login_cancelled");
    expect(harness.runnerShutdown).toHaveBeenCalledTimes(1);
    await expect(harness.service.start(ADMIN, "c2")).rejects.toMatchObject({
      code: "login_limit_reached",
    });
  });
});
