import { randomUUID } from "node:crypto";
import * as nodeFs from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import {
  picaHelperPath,
  readPicaInvocationFile,
  removePicaInvocationFile,
  writePicaInvocationFile,
} from "./PicaInvocationFile";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof nodeFs>();
  return {
    ...actual,
    closeSync: vi.fn(actual.closeSync),
    fchmodSync: vi.fn(actual.fchmodSync),
    fstatSync: vi.fn(actual.fstatSync),
    lstatSync: vi.fn(actual.lstatSync),
    mkdirSync: vi.fn(actual.mkdirSync),
    openSync: vi.fn(actual.openSync),
    readSync: vi.fn(actual.readSync),
    realpathSync: vi.fn(actual.realpathSync),
    rmdirSync: vi.fn(actual.rmdirSync),
    unlinkSync: vi.fn(actual.unlinkSync),
    writeSync: vi.fn(actual.writeSync),
  };
});

const actualFs = await vi.importActual<typeof nodeFs>("node:fs");
const AUTHORIZATION = `Bearer ${"a".repeat(43)}`;
const URL_VALUE = "http://127.0.0.1:1/tool";
const descriptor = { authorization: AUTHORIZATION, url: URL_VALUE };

type FactsOverride = Record<string, unknown> | null;

let root = "";
let workspace = "";
let factsQueue: FactsOverride[] = [];

function withFacts(facts: nodeFs.Stats, override: FactsOverride): nodeFs.Stats {
  if (override === null) return facts;
  return new Proxy(facts, {
    get: (target, key) =>
      key in override ? override[String(key)] : Reflect.get(target, key),
  });
}

function overrideFileFacts(...queue: FactsOverride[]): void {
  factsQueue = queue;
}

function plant(contents: string, mode = 0o600): string {
  const directory = path.join(workspace, `.pica-${randomUUID()}`);
  actualFs.mkdirSync(directory, { mode: 0o700 });
  const file = path.join(directory, "invocation.json");
  actualFs.writeFileSync(file, contents, { mode });
  return file;
}

function errorWithCode(code: string): Error {
  return Object.assign(new Error(code), { code });
}

beforeAll(async () => {
  const base = pagesTempDirectory("pica-invocation-test");
  await mkdir(base, { recursive: true });
  root = await mkdtemp(path.join(base, "run-"));
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

beforeEach(async () => {
  workspace = await mkdtemp(path.join(root, "workspace-"));
  factsQueue = [];
  vi.mocked(nodeFs.fstatSync).mockImplementation((handle: number) => {
    const facts = actualFs.fstatSync(handle);
    return facts.isFile()
      ? withFacts(facts, factsQueue.shift() ?? null)
      : facts;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(nodeFs.fstatSync).mockReset();
  for (const name of [
    "closeSync",
    "fchmodSync",
    "fstatSync",
    "lstatSync",
    "mkdirSync",
    "openSync",
    "readSync",
    "realpathSync",
    "rmdirSync",
    "unlinkSync",
    "writeSync",
  ] as const)
    vi.mocked(nodeFs[name])
      .mockReset()
      .mockImplementation(actualFs[name] as never);
});

it("writes, reads and removes a descriptor with its helper", () => {
  const file = writePicaInvocationFile(workspace, descriptor, "#!/bin/sh\n");
  expect(path.basename(file)).toBe("invocation.json");
  expect(picaHelperPath(file)).toBe(
    path.join(path.dirname(file), "pages-pica"),
  );
  expect(actualFs.existsSync(picaHelperPath(file))).toBe(true);
  expect(readPicaInvocationFile(file, URL_VALUE)).toEqual(descriptor);
  removePicaInvocationFile(workspace, file);
  expect(actualFs.existsSync(path.dirname(file))).toBe(false);
});

it("writes a descriptor without a helper and removes it", () => {
  const file = writePicaInvocationFile(workspace, descriptor);
  expect(actualFs.existsSync(picaHelperPath(file))).toBe(false);
  removePicaInvocationFile(workspace, file);
  expect(actualFs.existsSync(path.dirname(file))).toBe(false);
});

it("refuses invalid workspaces and oversized descriptors", () => {
  expect(() => writePicaInvocationFile("relative", descriptor)).toThrow(
    "Invalid Pica invocation directory",
  );
  expect(() => writePicaInvocationFile(`${workspace}/.`, descriptor)).toThrow(
    "Invalid Pica invocation directory",
  );
  expect(() =>
    writePicaInvocationFile(path.join(workspace, "missing"), descriptor),
  ).toThrow();
  expect(() =>
    writePicaInvocationFile(workspace, {
      authorization: "x".repeat(5_000),
      url: URL_VALUE,
    }),
  ).toThrow("Invalid Pica invocation descriptor");
});

it("refuses a workspace that is not private", () => {
  actualFs.chmodSync(workspace, 0o755);
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Invalid Pica invocation directory",
  );
});

it("refuses a workspace when the account cannot be determined", () => {
  vi.spyOn(process, "getuid").mockReturnValue(undefined as unknown as number);
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Invalid Pica invocation directory",
  );
});

it("refuses a workspace owned by another account", () => {
  vi.spyOn(process, "getuid").mockReturnValue(-5);
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Invalid Pica invocation directory",
  );
});

it("refuses a workspace that changed under its path", () => {
  vi.mocked(nodeFs.realpathSync).mockReturnValueOnce("/elsewhere");
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Pica invocation directory changed",
  );
});

it("cleans up and rethrows when the descriptor landed elsewhere", () => {
  vi.mocked(nodeFs.realpathSync)
    .mockImplementationOnce(actualFs.realpathSync)
    .mockReturnValueOnce("/elsewhere");
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Pica invocation file changed",
  );
  expect(actualFs.readdirSync(workspace)).toEqual([]);
});

it("keeps the original error when the cleanup fails too", () => {
  vi.mocked(nodeFs.realpathSync)
    .mockImplementationOnce(actualFs.realpathSync)
    .mockReturnValueOnce("/elsewhere");
  vi.mocked(nodeFs.rmdirSync).mockImplementation(() => {
    throw new Error("cleanup failed");
  });
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Pica invocation file changed",
  );
});

it("refuses a private directory that is not private", () => {
  vi.mocked(nodeFs.mkdirSync).mockImplementation(((
    target: string,
    options: nodeFs.MakeDirectoryOptions,
  ) => {
    const result = actualFs.mkdirSync(target, options);
    actualFs.chmodSync(target, 0o755);
    return result;
  }) as never);
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Invalid Pica invocation directory",
  );
});

it("fails when a write makes no progress", () => {
  vi.mocked(nodeFs.writeSync).mockReturnValue(0);
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Pica invocation write failed",
  );
});

it("continues after a partial write", () => {
  vi.mocked(nodeFs.writeSync).mockImplementation(((
    handle: number,
    contents: Buffer,
    offset: number,
    length: number,
  ) =>
    actualFs.writeSync(
      handle,
      contents,
      offset,
      Math.min(length, 7),
    )) as never);
  const file = writePicaInvocationFile(workspace, descriptor);
  expect(readPicaInvocationFile(file, URL_VALUE)).toEqual(descriptor);
});

const BAD_FILE_FACTS: readonly Record<string, unknown>[] = [
  { isFile: () => false },
  { nlink: 2 },
  { mode: 0o100644 },
  { uid: -5 },
  { size: 5_000 },
];

it.each(BAD_FILE_FACTS)("refuses a written file with facts %o", (facts) => {
  overrideFileFacts(facts);
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Invalid Pica invocation file",
  );
});

it("refuses a written file when the account is unknown", () => {
  const ownUid = process.getuid?.() ?? 0;
  const getuid = vi.spyOn(process, "getuid");
  getuid.mockReturnValueOnce(ownUid);
  getuid.mockReturnValueOnce(ownUid);
  getuid.mockReturnValueOnce(undefined as unknown as number);
  expect(() => writePicaInvocationFile(workspace, descriptor)).toThrow(
    "Invalid Pica invocation file",
  );
});

it("validates the descriptor file path", () => {
  const file = writePicaInvocationFile(workspace, descriptor);
  const directory = path.dirname(file);
  expect(() => picaHelperPath(path.join(directory, "other.json"))).toThrow(
    "Invalid Pica invocation file",
  );
  expect(() =>
    picaHelperPath(path.join(workspace, "plain", "invocation.json")),
  ).toThrow("Invalid Pica invocation file");
  expect(() =>
    picaHelperPath(`${workspace}//${path.basename(directory)}/invocation.json`),
  ).toThrow("Invalid Pica invocation file");
});

it("refuses to remove from another workspace", () => {
  const file = writePicaInvocationFile(workspace, descriptor);
  expect(() => removePicaInvocationFile("/other", file)).toThrow(
    "Invalid Pica invocation workspace",
  );
});

it("refuses to remove a directory that was swapped", () => {
  const file = writePicaInvocationFile(workspace, descriptor);
  const real = actualFs.lstatSync(path.dirname(file));
  vi.mocked(nodeFs.lstatSync).mockReturnValue(
    new Proxy(real, {
      get: (target, key) =>
        key === "ino" ? target.ino + 1 : Reflect.get(target, key),
    }),
  );
  expect(() => removePicaInvocationFile(workspace, file)).toThrow(
    "Pica invocation directory changed",
  );
  const dev = vi.mocked(nodeFs.lstatSync);
  dev.mockReturnValue(
    new Proxy(real, {
      get: (target, key) =>
        key === "dev" ? target.dev + 1 : Reflect.get(target, key),
    }),
  );
  expect(() => removePicaInvocationFile(workspace, file)).toThrow(
    "Pica invocation directory changed",
  );
});

it("rethrows an unexpected failure to remove an entry", () => {
  const file = writePicaInvocationFile(workspace, descriptor);
  const unlink = vi.mocked(nodeFs.unlinkSync);
  unlink.mockImplementation(() => {
    throw errorWithCode("EACCES");
  });
  expect(() => removePicaInvocationFile(workspace, file)).toThrow("EACCES");
  unlink.mockImplementation(() => {
    throw new Error("plain");
  });
  expect(() => removePicaInvocationFile(workspace, file)).toThrow("plain");
  unlink.mockImplementation(() => {
    throw "text";
  });
  expect(() => removePicaInvocationFile(workspace, file)).toThrow();
});

it("refuses to remove a directory that is not private", () => {
  const file = plant("{}");
  actualFs.chmodSync(path.dirname(file), 0o755);
  expect(() => removePicaInvocationFile(workspace, file)).toThrow(
    "Invalid Pica invocation directory",
  );
});

it("reads only a descriptor for the expected destination", () => {
  const valid = JSON.stringify(descriptor);
  expect(readPicaInvocationFile(plant(valid), URL_VALUE)).toEqual(descriptor);
  const invalid = [
    "1",
    "null",
    JSON.stringify({ authorization: AUTHORIZATION }),
    JSON.stringify({ url: URL_VALUE }),
    JSON.stringify({ ...descriptor, url: "http://other" }),
    JSON.stringify({ ...descriptor, authorization: 5 }),
    JSON.stringify({ ...descriptor, authorization: "Bearer short" }),
  ];
  for (const contents of invalid)
    expect(() => readPicaInvocationFile(plant(contents), URL_VALUE)).toThrow(
      "Invalid Pica invocation descriptor",
    );
});

it.each(BAD_FILE_FACTS)("refuses a read file with facts %o", (facts) => {
  const file = plant(JSON.stringify(descriptor));
  overrideFileFacts(facts);
  expect(() => readPicaInvocationFile(file, URL_VALUE)).toThrow(
    "Invalid Pica invocation file",
  );
});

it("refuses a file that grew beyond the limit while it was read", () => {
  const file = plant(JSON.stringify(descriptor));
  vi.mocked(nodeFs.readSync).mockReturnValue(4_097);
  expect(() => readPicaInvocationFile(file, URL_VALUE)).toThrow(
    "Invalid Pica invocation file",
  );
});

it("refuses a file that changed while it was read", () => {
  const file = plant(JSON.stringify(descriptor));
  const changes: readonly [FactsOverride[], string][] = [
    [[null, null, null, { ino: 1 }], "Pica invocation file changed"],
    [[null, null, null, { dev: 1 }], "Pica invocation file changed"],
    [[null, { size: 3 }, null, null], "Pica invocation file changed"],
    [[null, { size: 3 }, null, { size: 3 }], "Pica invocation file changed"],
    [
      [null, { mtimeMs: 1 }, null, { mtimeMs: 2 }],
      "Pica invocation file changed",
    ],
    [
      [null, { ctimeMs: 1 }, null, { ctimeMs: 2 }],
      "Pica invocation file changed",
    ],
  ];
  for (const [queue, message] of changes) {
    overrideFileFacts(...queue);
    expect(() => readPicaInvocationFile(file, URL_VALUE)).toThrow(message);
  }
});

it("refuses a file that moved while it was read", () => {
  const file = plant(JSON.stringify(descriptor));
  vi.mocked(nodeFs.realpathSync)
    .mockImplementationOnce(actualFs.realpathSync)
    .mockReturnValueOnce("/elsewhere");
  expect(() => readPicaInvocationFile(file, URL_VALUE)).toThrow(
    "Pica invocation file changed",
  );
});
