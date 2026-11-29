import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ReleaseIncompatibleError,
  ReleaseMetadataError,
  nodeRuntimeRelease,
  pythonRuntimeRelease,
} from "./AgentToolRuntimeReleases";

import type { ReleaseMetadataRead } from "./AgentToolRuntimeReleases";

const NODE_SOURCE = { kind: "node", major: 24 } as const;
const PYTHON_SOURCE = {
  kind: "python",
  repository: "astral-sh/python-build-standalone",
  line: "3.14",
} as const;
const DIGEST = "a".repeat(64);
const PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");
const ARCH = Object.getOwnPropertyDescriptor(process, "arch");

function system(platform: string, arch: string): void {
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true,
  });
  Object.defineProperty(process, "arch", { value: arch, configurable: true });
}

afterEach(() => {
  if (PLATFORM) Object.defineProperty(process, "platform", PLATFORM);
  if (ARCH) Object.defineProperty(process, "arch", ARCH);
});

function nodeReader(index: unknown, sums: string): ReleaseMetadataRead {
  return vi.fn((url: string) =>
    Promise.resolve(url.endsWith("index.json") ? JSON.stringify(index) : sums),
  );
}

describe("nodeRuntimeRelease", () => {
  const index = [
    "skip",
    { version: 24 },
    { version: "v24.1.0", files: ["linux-x64"] },
    { version: "v24.3.0", files: ["linux-x64", "linux-arm64"] },
    { version: "v24.9.0", files: ["osx-x64"] },
    { version: "v24.9.0-rc1", files: ["linux-x64"] },
    { version: "v22.0.0", files: ["linux-x64"] },
    { version: "v24.2.0" },
  ];

  it("resolves the newest release of the major line for x64", async () => {
    system("linux", "x64");
    const sums = `${DIGEST}  node-v24.3.0-linux-x64.tar.gz\nnoise`;
    const release = await nodeRuntimeRelease(
      NODE_SOURCE,
      null,
      nodeReader(index, sums),
    );
    expect(release).toEqual({
      version: "24.3.0",
      integrity: `sha256:${DIGEST}`,
      archiveUrl:
        "https://nodejs.org/dist/v24.3.0/node-v24.3.0-linux-x64.tar.gz",
      dependencies: {},
    });
  });

  it("resolves an exact release for arm64", async () => {
    system("linux", "arm64");
    const sums = `${DIGEST}  node-v24.1.0-linux-arm64.tar.gz`;
    const release = await nodeRuntimeRelease(
      NODE_SOURCE,
      "24.1.0",
      nodeReader([{ version: "v24.1.0", files: ["linux-arm64"] }], sums),
    );
    expect(release.version).toBe("24.1.0");
  });

  it("rejects an unsupported platform or architecture", async () => {
    const read = nodeReader(index, "");
    system("darwin", "x64");
    await expect(nodeRuntimeRelease(NODE_SOURCE, null, read)).rejects.toThrow(
      ReleaseMetadataError,
    );
    system("linux", "ia32");
    await expect(nodeRuntimeRelease(NODE_SOURCE, null, read)).rejects.toThrow(
      ReleaseMetadataError,
    );
  });

  it("rejects malformed metadata", async () => {
    system("linux", "x64");
    const invalid: ReleaseMetadataRead = () => Promise.resolve("{nope");
    await expect(
      nodeRuntimeRelease(NODE_SOURCE, null, invalid),
    ).rejects.toThrow(ReleaseMetadataError);
    await expect(
      nodeRuntimeRelease(NODE_SOURCE, null, nodeReader({}, "")),
    ).rejects.toThrow(ReleaseMetadataError);
  });

  it("distinguishes no release from an unknown exact version", async () => {
    system("linux", "x64");
    await expect(
      nodeRuntimeRelease(NODE_SOURCE, null, nodeReader([], "")),
    ).rejects.toThrow(ReleaseIncompatibleError);
    await expect(
      nodeRuntimeRelease(NODE_SOURCE, "24.9.9", nodeReader(index, "")),
    ).rejects.toThrow(ReleaseMetadataError);
  });

  it("rejects a release without a published digest", async () => {
    system("linux", "x64");
    await expect(
      nodeRuntimeRelease(NODE_SOURCE, null, nodeReader(index, "nothing")),
    ).rejects.toThrow(ReleaseMetadataError);
  });
});

function asset(
  version: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const name = `cpython-${version}+20250101-x86_64-unknown-linux-gnu-install_only.tar.gz`;
  return {
    name,
    digest: `sha256:${DIGEST}`,
    browser_download_url: `https://github.com/astral-sh/python-build-standalone/releases/download/20250101/${encodeURIComponent(name)}`,
    ...overrides,
  };
}

function pythonRelease(
  assets: unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    tag_name: "20250101",
    draft: false,
    prerelease: false,
    assets,
    ...overrides,
  };
}

function pythonReader(document: unknown): ReleaseMetadataRead {
  return vi.fn(() => Promise.resolve(JSON.stringify(document)));
}

describe("pythonRuntimeRelease", () => {
  it("takes the newest build of the latest release", async () => {
    system("linux", "x64");
    const read = pythonReader(
      pythonRelease([
        asset("3.14.1"),
        asset("3.14.3"),
        asset("3.13.9"),
        asset("3.14.2"),
        "skip",
        { name: "other" },
        {},
        asset("3.14.0-rc1"),
      ]),
    );
    const result = await pythonRuntimeRelease(PYTHON_SOURCE, null, read);
    expect(result.version).toBe("3.14.3");
    expect(result.integrity).toBe(`sha256:${DIGEST}`);
    expect(read).toHaveBeenCalledWith(
      "https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest",
      expect.any(Object),
      expect.any(Number),
    );
  });

  it("looks an exact version up in the recent releases on arm64", async () => {
    system("linux", "arm64");
    const arm = {
      name: "cpython-3.14.1+20250101-aarch64-unknown-linux-gnu-install_only.tar.gz",
    };
    const read = pythonReader([
      pythonRelease([], { draft: true }),
      pythonRelease([], { prerelease: true }),
      pythonRelease([], { tag_name: "latest" }),
      pythonRelease([], { tag_name: 5 }),
      pythonRelease([], { assets: null }),
      "skip",
      pythonRelease([
        {
          ...arm,
          digest: `sha256:${DIGEST}`,
          browser_download_url: `https://github.com/astral-sh/python-build-standalone/releases/download/20250101/${encodeURIComponent(arm.name)}`,
        },
      ]),
    ]);
    const result = await pythonRuntimeRelease(PYTHON_SOURCE, "3.14.1", read);
    expect(result.version).toBe("3.14.1");
    expect(read).toHaveBeenCalledWith(
      expect.stringContaining("?per_page=5"),
      expect.any(Object),
      expect.any(Number),
    );
  });
});

describe("pythonRuntimeRelease failures", () => {
  it("rejects an asset with a bad digest or address", async () => {
    system("linux", "x64");
    for (const bad of [
      { digest: null },
      { digest: "sha256:zz" },
      { browser_download_url: "https://example.org/x" },
    ])
      await expect(
        pythonRuntimeRelease(
          PYTHON_SOURCE,
          null,
          pythonReader(pythonRelease([asset("3.14.1", bad)])),
        ),
      ).rejects.toThrow(ReleaseMetadataError);
  });

  it("fails on unusable documents, unknown versions and platforms", async () => {
    system("linux", "x64");
    await expect(
      pythonRuntimeRelease(PYTHON_SOURCE, null, () => Promise.resolve("{x")),
    ).rejects.toThrow(ReleaseMetadataError);
    await expect(
      pythonRuntimeRelease(
        PYTHON_SOURCE,
        null,
        pythonReader(pythonRelease([])),
      ),
    ).rejects.toThrow(ReleaseIncompatibleError);
    await expect(
      pythonRuntimeRelease(
        PYTHON_SOURCE,
        "3.14.9",
        pythonReader([pythonRelease([asset("3.14.1")])]),
      ),
    ).rejects.toThrow(ReleaseMetadataError);
    system("darwin", "x64");
    await expect(
      pythonRuntimeRelease(
        PYTHON_SOURCE,
        null,
        pythonReader(pythonRelease([asset("3.14.1")])),
      ),
    ).rejects.toThrow(ReleaseMetadataError);
    system("linux", "ia32");
    await expect(
      pythonRuntimeRelease(
        PYTHON_SOURCE,
        null,
        pythonReader(pythonRelease([asset("3.14.1")])),
      ),
    ).rejects.toThrow(ReleaseMetadataError);
  });
});
