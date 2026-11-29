import { createHmac } from "node:crypto";

import { expect, it, vi } from "vitest";

import { createChatCallIce, turnCredential } from "./ChatCallIce";

const mocks = vi.hoisted(() => ({
  logged: vi.fn(),
  files: new Map<string, string>(),
}));

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: mocks.logged }));
vi.mock("node:fs/promises", () => ({
  readFile: async (file: string): Promise<string> => {
    const content = mocks.files.get(file);
    if (content === undefined) throw new Error("ENOENT");
    return content;
  },
}));

const now = new Date("2026-01-01T00:00:00.000Z");
const seconds = now.getTime() / 1000;

function secretFile(content: string): string {
  const file = `/secret-${mocks.files.size}`;
  mocks.files.set(file, content);
  return file;
}

it("builds the coturn credential from the secret", () => {
  const result = turnCredential("s", "call", 99);

  expect(result).toEqual({
    username: "99:call",
    credential: createHmac("sha1", "s").update("99:call").digest("base64"),
  });
});

it("names no server without a setting", async () => {
  expect(await createChatCallIce(undefined).configuration("c", now)).toEqual({
    iceServers: [],
    isRelayOnly: false,
  });
});

it("names no server for empty URL lists", async () => {
  const ice = createChatCallIce({ stunUrls: [], turnUrls: [] });

  expect(await ice.configuration("c")).toEqual({
    iceServers: [],
    isRelayOnly: false,
  });
});

it("names no TURN server without a secret file", async () => {
  const ice = createChatCallIce({ stunUrls: ["stun:a"], turnUrls: ["turn:a"] });

  expect(await ice.configuration("c", now)).toEqual({
    iceServers: [{ urls: ["stun:a"] }],
    isRelayOnly: false,
  });
});

it("issues STUN and TURN with the default lifetime", async () => {
  const file = secretFile(" shh \n");
  const ice = createChatCallIce({
    stunUrls: ["stun:a"],
    turnUrls: ["turn:a"],
    turnSecretFile: file,
    relayOnly: true,
  });

  const result = await ice.configuration("c", now);

  expect(result.isRelayOnly).toBe(true);
  expect(result.iceServers).toEqual([
    { urls: ["stun:a"] },
    { urls: ["turn:a"], ...turnCredential("shh", "c", seconds + 3600) },
  ]);
});

it("uses the configured lifetime and does not force the relay", async () => {
  const file = secretFile("shh");
  const ice = createChatCallIce({
    turnUrls: ["turn:a"],
    turnSecretFile: file,
    turnCredentialSeconds: 120,
    relayOnly: false,
  });

  expect(await ice.configuration("c", now)).toEqual({
    iceServers: [
      { urls: ["turn:a"], ...turnCredential("shh", "c", seconds + 120) },
    ],
    isRelayOnly: false,
  });
});

it("leaves out TURN for an empty or unreadable secret file", async () => {
  const empty = secretFile("  \n");
  const missing = "/missing";

  for (const file of [empty, missing]) {
    const ice = createChatCallIce({
      turnUrls: ["turn:a"],
      turnSecretFile: file,
      relayOnly: true,
    });
    expect(await ice.configuration("c", now)).toEqual({
      iceServers: [],
      isRelayOnly: false,
    });
  }
  expect(mocks.logged).toHaveBeenCalledTimes(1);
});
