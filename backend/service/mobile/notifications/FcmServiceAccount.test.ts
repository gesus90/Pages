import { generateKeyPairSync } from "node:crypto";
import * as fs from "node:fs";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type * as FileSystemModule from "node:fs";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";
import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import {
  FCM_SCOPE,
  FCM_TOKEN_ENDPOINT,
  readFcmServiceAccount,
} from "./FcmServiceAccount";

vi.mock("@/backend/logging/Logger", () => ({
  logEvent: vi.fn(),
  logCaughtError: vi.fn(),
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof FileSystemModule>();

  return { ...actual, closeSync: vi.fn(actual.closeSync) };
});

const RSA_PEM = generateKeyPairSync("rsa", {
  modulusLength: 2048,
}).privateKey.export({ type: "pkcs8", format: "pem" });
const EC_PEM = generateKeyPairSync("ec", {
  namedCurve: "P-256",
}).privateKey.export({ type: "pkcs8", format: "pem" });

const VALID = {
  type: "service_account",
  project_id: "pages-push-1",
  client_email: "sender@pages-push-1.iam.gserviceaccount.com",
  private_key: RSA_PEM,
};

let directory = "";
let counter = 0;

function write(content: string, mode = 0o600): string {
  counter += 1;
  const filePath = path.join(directory, `key-${counter}.json`);

  writeFileSync(filePath, content);
  chmodSync(filePath, mode);

  return filePath;
}

function reasons(): unknown[] {
  return vi
    .mocked(logEvent)
    .mock.calls.map((call) => call[0].metadata?.["reason"]);
}

beforeAll(() => {
  const root = pagesTempDirectory("mobile-notification-tests");

  mkdirSync(root, { recursive: true });
  directory = mkdtempSync(path.join(root, "service-account-"));
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

describe("readFcmServiceAccount", () => {
  it("exposes the fixed endpoint and scope", () => {
    expect(FCM_TOKEN_ENDPOINT).toBe("https://oauth2.googleapis.com/token");
    expect(FCM_SCOPE).toContain("firebase.messaging");
  });

  it("reads a valid key file owned by the user without a warning", () => {
    expect(readFcmServiceAccount(write(JSON.stringify(VALID)))).toEqual({
      projectId: VALID.project_id,
      clientEmail: VALID.client_email,
      privateKey: RSA_PEM,
    });
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("accepts the fixed token endpoint in the file", () => {
    const content = JSON.stringify({ ...VALID, token_uri: FCM_TOKEN_ENDPOINT });

    expect(readFcmServiceAccount(write(content))).not.toBeNull();
  });

  it("loads a file open to others but warns", () => {
    expect(
      readFcmServiceAccount(write(JSON.stringify(VALID), 0o644)),
    ).not.toBeNull();
    expect(reasons()).toEqual(["file_permissions_open"]);
  });

  it("does not check permissions on Windows", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");

    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      expect(
        readFcmServiceAccount(write(JSON.stringify(VALID), 0o644)),
      ).not.toBeNull();
    } finally {
      Object.defineProperty(
        process,
        "platform",
        platform as PropertyDescriptor,
      );
    }
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("reports a missing file, a directory and an oversized file as unreadable", () => {
    expect(
      readFcmServiceAccount(path.join(directory, "missing.json")),
    ).toBeNull();
    expect(readFcmServiceAccount(directory)).toBeNull();
    expect(readFcmServiceAccount(write(" ".repeat(70_000)))).toBeNull();
    expect(reasons()).toEqual(Array(3).fill("file_unreadable"));
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("logs a failure to close the file and still reads it", () => {
    vi.mocked(fs.closeSync).mockImplementationOnce(() => {
      throw new Error("close failed");
    });

    expect(readFcmServiceAccount(write(JSON.stringify(VALID)))).not.toBeNull();
    expect(logCaughtError).toHaveBeenCalledTimes(1);
  });

  it("rejects text that is not a JSON object", () => {
    for (const content of ["not json", "[]", "null", "5"]) {
      expect(readFcmServiceAccount(write(content))).toBeNull();
    }
    expect(reasons()).toEqual(Array(4).fill("invalid_json"));
  });

  it("rejects a file that names another token endpoint", () => {
    const content = JSON.stringify({
      ...VALID,
      token_uri: "https://evil.example/",
    });

    expect(readFcmServiceAccount(write(content))).toBeNull();
    expect(reasons()).toEqual(["invalid_fields"]);
  });

  it("rejects a file with missing or malformed fields", () => {
    const variants = [
      { ...VALID, type: "user" },
      { ...VALID, project_id: undefined },
      { ...VALID, project_id: "Bad_Project" },
      { ...VALID, project_id: 7 },
      { ...VALID, client_email: "" },
      { ...VALID, client_email: "no-at-sign" },
      { ...VALID, private_key: undefined },
    ];

    for (const variant of variants) {
      expect(readFcmServiceAccount(write(JSON.stringify(variant)))).toBeNull();
    }
    expect(reasons()).toEqual(Array(variants.length).fill("invalid_fields"));
  });

  it("rejects a key that is not an RSA private key", () => {
    for (const privateKey of ["not a pem", EC_PEM]) {
      expect(
        readFcmServiceAccount(
          write(JSON.stringify({ ...VALID, private_key: privateKey })),
        ),
      ).toBeNull();
    }
    expect(reasons()).toEqual(["invalid_key", "invalid_key"]);
  });
});
