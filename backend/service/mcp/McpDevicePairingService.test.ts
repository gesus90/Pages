import { describe, expect, it, vi } from "vitest";

import { McpDevicePairingService } from "./McpDevicePairingService";

import { createAgentCredential } from "@/backend/security/AgentCredential";
import { hashMcpDeviceValue } from "@/backend/security/McpDeviceCredential";

import type {
  McpDevicePairingRepository,
  McpPairingInsertion,
  StoredMcpPairing,
} from "@/backend/database/repositories/mcp/McpDevicePairingRepository";

/** A controlled double standing in for a collaborator the test does not exercise. */
function stub<T>(value: unknown): T {
  return value as T;
}

const CODE = "BCDF-GHJK";
const NOW = 10_000;
const secret = createAgentCredential();

function pairing(overrides: Partial<StoredMcpPairing> = {}): StoredMcpPairing {
  return {
    id: "p1",
    deviceSecretHash: hashMcpDeviceValue("device-secret", secret),
    deviceName: "Laptop",
    clientVersion: "1.0",
    status: "pending",
    userId: null,
    expiresAt: NOW + 1000,
    ...overrides,
  };
}

function build(repository: Record<string, unknown>): McpDevicePairingService {
  return new McpDevicePairingService(
    stub<McpDevicePairingRepository>(repository),
    () => NOW,
  );
}

const startInput = {
  device: " Laptop ",
  clientVersion: "1.0",
  address: "10.0.0.1",
  origin: "https://pages.test",
};

describe("McpDevicePairingService start", () => {
  it("stores a request and returns the code and link", async () => {
    const insertWithinLimits = vi.fn(
      async (): Promise<McpPairingInsertion> => ({ kind: "stored" }),
    );
    const started = await build({ insertWithinLimits }).start(startInput);
    expect(started.userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/u);
    expect(started.verificationUrl).toBe(
      `https://pages.test/koppeln?code=${started.userCode}`,
    );
    expect(insertWithinLimits).toHaveBeenCalledTimes(1);
  });

  it("retries a taken code and then gives up", async () => {
    const taken = vi.fn(async (): Promise<McpPairingInsertion> => ({
      kind: "code_taken",
    }));
    await expect(
      build({ insertWithinLimits: taken }).start(startInput),
    ).rejects.toMatchObject({ code: "temporarily_unavailable", status: 503 });
    expect(taken).toHaveBeenCalledTimes(5);
  });

  it("reports a limit with the seconds to wait", async () => {
    const limited = async (): Promise<McpPairingInsertion> => ({
      kind: "limited",
      retryAfterMs: 1500,
    });
    await expect(
      build({ insertWithinLimits: limited }).start(startInput),
    ).rejects.toMatchObject({ code: "slow_down", retryAfterSeconds: 2 });
  });

  it("rejects bad names and versions", async () => {
    const service = build({});
    for (const device of [1, "  ", "x".repeat(500), "a\nb"]) {
      await expect(
        service.start({ ...startInput, device }),
      ).rejects.toMatchObject({ code: "invalid_request" });
    }
  });

  it("uses the real clock by default", async () => {
    const service = new McpDevicePairingService(
      stub<McpDevicePairingRepository>({
        insertWithinLimits: async () => ({ kind: "stored" }),
      }),
    );
    await expect(service.start(startInput)).resolves.toBeDefined();
  });
});

describe("McpDevicePairingService collect", () => {
  const proof = { userCode: CODE, deviceSecret: secret };

  async function collectError(
    stored: StoredMcpPairing | null,
    notePoll = true,
  ): Promise<unknown> {
    return build({
      findByCodeHash: async () => stored,
      notePoll: async () => notePoll,
    })
      .collect(proof)
      .catch((error: unknown) => error);
  }

  it("maps every state to its error", async () => {
    expect(await collectError(null)).toMatchObject({ code: "invalid_grant" });
    expect(await collectError(pairing({ status: "collected" }))).toMatchObject({
      code: "invalid_grant",
    });
    expect(await collectError(pairing(), false)).toMatchObject({
      code: "slow_down",
    });
    expect(await collectError(pairing({ status: "denied" }))).toMatchObject({
      code: "access_denied",
    });
    expect(await collectError(pairing({ status: "cancelled" }))).toMatchObject({
      code: "expired_token",
    });
    expect(await collectError(pairing({ expiresAt: NOW }))).toMatchObject({
      code: "expired_token",
    });
    expect(await collectError(pairing())).toMatchObject({
      code: "authorization_pending",
    });
  });

  it("rejects a wrong secret and malformed proofs", async () => {
    const service = build({ findByCodeHash: async () => pairing() });
    await expect(
      service.collect({
        userCode: CODE,
        deviceSecret: createAgentCredential(),
      }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    await expect(
      service.collect({ userCode: "bad", deviceSecret: secret }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
    await expect(
      service.collect({ userCode: CODE, deviceSecret: "short" }),
    ).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("hands out the token of an approved request once", async () => {
    const collect = vi.fn(async () => ({
      deviceId: "d1",
      deviceName: "Laptop",
      displayName: "Ada",
      username: "ada",
    }));
    const service = build({
      findByCodeHash: async () => pairing({ status: "approved" }),
      notePoll: async () => true,
      collect,
    });
    const result = await service.collect(proof);
    expect(result).toMatchObject({
      deviceId: "d1",
      account: { displayName: "Ada", username: "ada" },
    });
    expect(result.token).toHaveLength(43);
  });

  it("fails when another query claimed the request first", async () => {
    const service = build({
      findByCodeHash: async () => pairing({ status: "approved" }),
      notePoll: async () => true,
      collect: async () => null,
    });
    await expect(service.collect(proof)).rejects.toMatchObject({
      code: "invalid_grant",
    });
  });
});

describe("McpDevicePairingService cancel", () => {
  const proof = { userCode: CODE, deviceSecret: secret };

  it("cancels an open request", async () => {
    const cancel = vi.fn(async () => true);
    await build({ findByCodeHash: async () => pairing(), cancel }).cancel(
      proof,
    );
    expect(cancel).toHaveBeenCalledWith("p1");
  });

  it("refuses a collected request", async () => {
    const service = build({
      findByCodeHash: async () => pairing({ status: "collected" }),
    });
    await expect(service.cancel(proof)).rejects.toMatchObject({
      code: "invalid_grant",
    });
  });
});

describe("McpDevicePairingService inspect and decide", () => {
  it("describes missing and invalid codes", async () => {
    const service = build({});
    expect((await service.inspect(null, "u")).state).toBe("missing");
    expect((await service.inspect("", "u")).state).toBe("missing");
    expect((await service.inspect("nonsense", "u")).state).toBe("invalid");
  });

  async function inspectWith(
    stored: StoredMcpPairing | null,
  ): Promise<{ state: string; deviceName: string | null }> {
    return build({ findByCodeHash: async () => stored }).inspect(CODE, "u");
  }

  it("describes each stored state", async () => {
    expect((await inspectWith(null)).state).toBe("invalid");
    expect((await inspectWith(pairing({ status: "cancelled" }))).state).toBe(
      "expired",
    );
    expect((await inspectWith(pairing({ expiresAt: NOW }))).state).toBe(
      "expired",
    );
    expect(await inspectWith(pairing())).toMatchObject({
      state: "open",
      deviceName: "Laptop",
    });
    expect(
      (await inspectWith(pairing({ status: "approved", userId: "other" })))
        .state,
    ).toBe("invalid");
    expect(
      (await inspectWith(pairing({ status: "approved", userId: "u" }))).state,
    ).toBe("paired");
    expect(
      (await inspectWith(pairing({ status: "denied", userId: "u" }))).state,
    ).toBe("denied");
  });

  it("records a decision for a known code", async () => {
    const decide = vi.fn(async () => true);
    const service = build({ findByCodeHash: async () => pairing(), decide });
    await service.decide({ code: CODE, userId: "u", decision: "approved" });
    expect(decide).toHaveBeenCalledWith({
      id: "p1",
      userId: "u",
      status: "approved",
      now: NOW,
    });
  });

  it("ignores a decision for an unreadable or unknown code", async () => {
    const decide = vi.fn(async () => true);
    const service = build({ findByCodeHash: async () => null, decide });
    await service.decide({ code: "bad", userId: "u", decision: "denied" });
    await service.decide({ code: CODE, userId: "u", decision: "denied" });
    expect(decide).not.toHaveBeenCalled();
  });
});
