import { mkdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentToolFiles } from "./AgentToolFiles";
import {
  createToolsRoot,
  removeToolsRoot,
  writeToolsFile,
} from "./AgentToolFilesTestFixture";

import type { AgentToolUpdateSearchSnapshot } from "./AgentToolContracts";

const CHECKED = "2026-01-01T00:00:00.000Z";
const RELEASE = {
  version: "1.2.3",
  integrity: null,
  archiveUrl: null,
  dependencies: {},
};
const NODE_ARCHIVE =
  "https://nodejs.org/dist/v24.1.0/node-v24.1.0-linux-x64.tar.xz";
let root = "";
let files = new AgentToolFiles("/unused");
let warn = vi.spyOn(console, "warn");

function record(overrides: Record<string, unknown> = {}): unknown {
  return {
    checkedAt: CHECKED,
    latest: RELEASE,
    target: RELEASE,
    failure: null,
    ...overrides,
  };
}

async function readWith(
  records: Record<string, unknown>,
  searchedAt: unknown = CHECKED,
): Promise<AgentToolUpdateSearchSnapshot | null> {
  await writeToolsFile(root, "update-search.json", {
    version: 1,
    searchedAt,
    records,
  });
  return files.readUpdateSearch();
}

beforeEach(async () => {
  root = await createToolsRoot();
  files = new AgentToolFiles(root);
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeToolsRoot(root);
});

describe("AgentToolFiles update search state", () => {
  it("reads nothing before a first search without a warning", async () => {
    await expect(files.readUpdateSearch()).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps a snapshot across a write and a read", async () => {
    const snapshot: AgentToolUpdateSearchSnapshot = {
      version: 1,
      searchedAt: CHECKED,
      records: {
        codex: {
          checkedAt: CHECKED,
          latest: { ...RELEASE, cliVersion: "1.2.0" },
          target: null,
          failure: "failed",
        },
        node: {
          checkedAt: CHECKED,
          latest: {
            ...RELEASE,
            archiveUrl: NODE_ARCHIVE,
            integrity: "sha256:a",
          },
          target: null,
          failure: null,
        },
      },
    };
    await files.writeUpdateSearch(snapshot);
    await expect(files.readUpdateSearch()).resolves.toEqual(snapshot);
  });

  it("reads a snapshot of a search that never finished", async () => {
    await expect(readWith({}, null)).resolves.toEqual({
      version: 1,
      searchedAt: null,
      records: {},
    });
  });

  it.each([
    { label: "no object", content: "[]" },
    {
      label: "another version",
      content: '{"version":2,"searchedAt":null,"records":{}}',
    },
    {
      label: "an invalid time",
      content: '{"version":1,"searchedAt":"x","records":{}}',
    },
    {
      label: "a time that is no text",
      content: '{"version":1,"searchedAt":5,"records":{}}',
    },
    { label: "no records", content: '{"version":1,"searchedAt":null}' },
  ])("rejects a snapshot with $label", async ({ content }) => {
    await writeToolsFile(root, "update-search.json", content);
    await expect(files.readUpdateSearch()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "[pages] Kept agent tool update search state is invalid.",
    );
  });

  it("reports unreadable JSON as invalid", async () => {
    await writeToolsFile(root, "update-search.json", "{");
    await expect(files.readUpdateSearch()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "[pages] Kept agent tool update search state cannot be read (invalid).",
    );
  });

  it("reports the code of a file that cannot be read", async () => {
    await mkdir(path.join(root, "update-search.json"));
    await expect(files.readUpdateSearch()).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "[pages] Kept agent tool update search state cannot be read (EISDIR).",
    );
  });
});

describe("AgentToolFiles update search records", () => {
  it("leaves out unknown tools and keeps the others", async () => {
    const snapshot = await readWith({ nothing: record(), claude: record() });
    expect(Object.keys(snapshot?.records ?? {})).toEqual(["claude"]);
  });

  it.each([
    { label: "a record that is no object", bad: "x" },
    { label: "an invalid check time", bad: record({ checkedAt: "x" }) },
    { label: "a check time that is no text", bad: record({ checkedAt: 1 }) },
    { label: "an unknown failure", bad: record({ failure: "boom" }) },
    {
      label: "a latest release that is no object",
      bad: record({ latest: "x" }),
    },
    { label: "a target that is no object", bad: record({ target: "x" }) },
  ])("leaves out $label", async ({ bad }) => {
    const snapshot = await readWith({ codex: bad, claude: record() });
    expect(Object.keys(snapshot?.records ?? {})).toEqual(["claude"]);
  });

  it.each([
    {
      label: "an unstable version",
      release: { ...RELEASE, version: "1.0.0-beta" },
    },
    { label: "a version that is no text", release: { ...RELEASE, version: 1 } },
    {
      label: "an integrity that is no text",
      release: { ...RELEASE, integrity: 1 },
    },
    {
      label: "an archive that is no text",
      release: { ...RELEASE, archiveUrl: 1 },
    },
    {
      label: "an unofficial archive for a package",
      release: { ...RELEASE, archiveUrl: NODE_ARCHIVE },
    },
    {
      label: "an unstable CLI version",
      release: { ...RELEASE, cliVersion: "x" },
    },
    {
      label: "dependencies that are no object",
      release: { ...RELEASE, dependencies: [] },
    },
    {
      label: "a dependency range that is no text",
      release: { ...RELEASE, dependencies: { a: 1 } },
    },
  ])("leaves out a release with $label", async ({ release }) => {
    const snapshot = await readWith({
      codex: record({ latest: release }),
      claude: record(),
    });
    expect(Object.keys(snapshot?.records ?? {})).toEqual(["claude"]);
  });

  it("keeps a record without releases", async () => {
    const snapshot = await readWith({
      claude: record({ latest: null, target: null }),
    });
    expect(snapshot?.records.claude).toEqual({
      checkedAt: CHECKED,
      latest: null,
      target: null,
      failure: null,
    });
  });

  it("keeps the CLI version and dependencies of a release", async () => {
    const release = {
      ...RELEASE,
      cliVersion: "1.0.0",
      dependencies: { a: "^1" },
    };
    const snapshot = await readWith({ codex: record({ target: release }) });
    expect(snapshot?.records.codex?.target).toEqual(release);
  });

  it("refuses an archive of another source for a runtime", async () => {
    const release = {
      ...RELEASE,
      archiveUrl: "https://example.com/node.tar.xz",
    };
    const snapshot = await readWith({ node: record({ target: release }) });
    expect(snapshot?.records).toEqual({});
  });

  it("refuses an archive that is not written in its normal form", async () => {
    const release = {
      ...RELEASE,
      archiveUrl: "https://nodejs.org/dist/../evil.tar.xz",
    };
    const snapshot = await readWith({ node: record({ latest: release }) });
    expect(snapshot?.records).toEqual({});
  });

  it("refuses a runtime release without an archive", async () => {
    const snapshot = await readWith({ node: record() });
    expect(snapshot?.records).toEqual({});
  });
});
