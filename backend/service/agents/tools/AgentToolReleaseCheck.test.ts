import { afterEach, describe, expect, it, vi } from "vitest";

import { agentToolDefinition } from "./AgentToolRegistry";
import { AgentToolReleaseCheck } from "./AgentToolReleaseCheck";

const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const DIGEST = `sha256:${"b".repeat(64)}`;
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

type Fetcher = ReturnType<typeof vi.fn<typeof fetch>>;

function checkWith(fetcher: Fetcher): AgentToolReleaseCheck {
  return new AgentToolReleaseCheck(fetcher);
}

function respond(body: unknown, status = 200): Fetcher {
  return vi.fn<typeof fetch>().mockImplementation(() =>
    Promise.resolve(
      new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
      }),
    ),
  );
}

function manifest(overrides: Record<string, unknown> = {}): unknown {
  return {
    name: "@openai/codex",
    version: "0.170.0",
    dist: { integrity: INTEGRITY },
    dependencies: { left: "1.0.0", broken: 5 },
    ...overrides,
  };
}

const CODEX = agentToolDefinition("codex");
const SIGNAL = new AbortController().signal;

describe("AgentToolReleaseCheck npm releases", () => {
  it("resolves the latest manifest of a package", async () => {
    const fetcher = respond(manifest());
    const outcome = await checkWith(fetcher).latest(CODEX, SIGNAL);
    expect(outcome).toEqual({
      ok: true,
      release: {
        version: "0.170.0",
        integrity: INTEGRITY,
        archiveUrl: null,
        dependencies: { left: "1.0.0" },
      },
    });
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "https://registry.npmjs.org/%40openai/codex/latest",
    );
  });

  it("resolves an exact version and tolerates missing dependencies", async () => {
    const fetcher = respond(manifest({ dependencies: [] }));
    const outcome = await checkWith(fetcher).resolve(CODEX, "0.170.0", SIGNAL);
    expect(outcome.ok && outcome.release.dependencies).toEqual({});
    expect(fetcher.mock.calls[0]?.[0]).toContain("/0.170.0");
  });

  it("fails for a tool without a release source", async () => {
    const outcome = await checkWith(respond({})).latest(
      agentToolDefinition("bubblewrap"),
      SIGNAL,
    );
    expect(outcome).toEqual({ ok: false, failure: "failed" });
  });

  it("fails when the published version differs from the requested one", async () => {
    const outcome = await checkWith(respond(manifest())).resolve(
      CODEX,
      "0.169.0",
      SIGNAL,
    );
    expect(outcome).toEqual({ ok: false, failure: "failed" });
  });

  it("marks a version below the minimum as incompatible", async () => {
    const outcome = await checkWith(
      respond(manifest({ version: "0.100.0" })),
    ).latest(CODEX, SIGNAL);
    expect(outcome).toEqual({ ok: false, failure: "incompatible" });
  });

  it("marks a pre-release as incompatible", async () => {
    const outcome = await checkWith(
      respond(manifest({ version: "0.171.0-rc.1" })),
    ).latest(CODEX, SIGNAL);
    expect(outcome).toEqual({ ok: false, failure: "incompatible" });
  });

  it.each([
    ["another package name", manifest({ name: "evil" })],
    ["a missing version", manifest({ version: 3 })],
    ["a missing dist", manifest({ dist: "x" })],
    ["a missing integrity", manifest({ dist: {} })],
    ["a malformed integrity", manifest({ dist: { integrity: "md5-abc" } })],
    ["invalid JSON", "{nope"],
    ["a non-object document", "[]"],
  ])("fails the check for %s", async (_, body) => {
    const outcome = await checkWith(respond(body)).latest(CODEX, SIGNAL);
    expect(outcome).toEqual({ ok: false, failure: "failed" });
  });
});

describe("AgentToolReleaseCheck transport", () => {
  it("reports a network error as unreachable", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("down"));
    expect(await checkWith(fetcher).latest(CODEX, SIGNAL)).toEqual({
      ok: false,
      failure: "unreachable",
    });
  });

  it("reports a missing release as failed and a server error as unreachable", async () => {
    expect(await checkWith(respond("", 404)).latest(CODEX, SIGNAL)).toEqual({
      ok: false,
      failure: "failed",
    });
    expect(await checkWith(respond("", 503)).latest(CODEX, SIGNAL)).toEqual({
      ok: false,
      failure: "unreachable",
    });
  });

  it("reports an unreadable body as unreachable", async () => {
    const response = {
      status: 200,
      ok: true,
      text: () => Promise.reject(new Error("reset")),
    } as unknown as Response;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
    expect(await checkWith(fetcher).latest(CODEX, SIGNAL)).toEqual({
      ok: false,
      failure: "unreachable",
    });
  });

  it("rejects a body above the size limit", async () => {
    const body = "x".repeat(4 * 1024 * 1024 + 1);
    expect(await checkWith(respond(body)).latest(CODEX, SIGNAL)).toEqual({
      ok: false,
      failure: "failed",
    });
  });

  it("rethrows an unexpected error while the signal is live", async () => {
    const response = {
      status: 200,
      ok: true,
      text: () => Promise.resolve(5),
    } as unknown as Response;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
    await expect(checkWith(fetcher).latest(CODEX, SIGNAL)).rejects.toThrow(
      TypeError,
    );
  });

  it("reports an unexpected error after an abort as unreachable", async () => {
    const controller = new AbortController();
    controller.abort();
    const response = {
      status: 200,
      ok: true,
      text: () => Promise.resolve(5),
    } as unknown as Response;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
    expect(await checkWith(fetcher).latest(CODEX, controller.signal)).toEqual({
      ok: false,
      failure: "unreachable",
    });
  });

  it("uses the global fetch by default", async () => {
    const global = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(manifest())));
    const outcome = await new AgentToolReleaseCheck().latest(CODEX, SIGNAL);
    expect(outcome.ok).toBe(true);
    global.mockRestore();
  });

  it("fails when the source is missing in the private release reader", async () => {
    const check = checkWith(respond({}));
    const read = Reflect.get(check, "release") as (
      tool: unknown,
      version: null,
      signal: AbortSignal,
    ) => Promise<unknown>;
    await expect(
      read.call(check, { release: null }, null, SIGNAL),
    ).rejects.toThrow();
  });
});

describe("AgentToolReleaseCheck GitHub releases", () => {
  const AGY = agentToolDefinition("antigravity_acp");
  const URL =
    "https://github.com/google-antigravity/antigravity-cli/releases/download/v1.6.0/agy_cli_linux_x64.tar.gz";

  function release(overrides: Record<string, unknown> = {}): unknown {
    return {
      tag_name: "v1.6.0",
      draft: false,
      prerelease: false,
      assets: [
        "skip",
        { name: "other" },
        {
          name: "agy_cli_linux_x64.tar.gz",
          digest: DIGEST,
          browser_download_url: URL,
        },
      ],
      ...overrides,
    };
  }

  it("resolves the latest asset of the architecture", async () => {
    system("linux", "x64");
    const fetcher = respond(release());
    const outcome = await checkWith(fetcher).latest(AGY, SIGNAL);
    expect(outcome).toEqual({
      ok: true,
      release: {
        version: "1.6.0",
        integrity: DIGEST,
        archiveUrl: URL,
        dependencies: {},
      },
    });
    expect(fetcher.mock.calls[0]?.[0]).toContain("/releases/latest");
  });

  it("resolves an exact tag", async () => {
    system("linux", "x64");
    const fetcher = respond(release());
    await checkWith(fetcher).resolve(AGY, "1.6.0", SIGNAL);
    expect(fetcher.mock.calls[0]?.[0]).toContain("/releases/tags/1.6.0");
  });

  it("fails without an asset for the platform", async () => {
    system("darwin", "x64");
    expect(await checkWith(respond(release())).latest(AGY, SIGNAL)).toEqual({
      ok: false,
      failure: "failed",
    });
    system("linux", "ppc");
    expect(await checkWith(respond(release())).latest(AGY, SIGNAL)).toEqual({
      ok: false,
      failure: "failed",
    });
  });

  it("marks pre-releases and non-stable tags as incompatible", async () => {
    system("linux", "x64");
    for (const overrides of [{ prerelease: true }, { tag_name: "nightly" }])
      expect(
        await checkWith(respond(release(overrides))).latest(AGY, SIGNAL),
      ).toEqual({ ok: false, failure: "incompatible" });
  });
});

describe("AgentToolReleaseCheck malformed GitHub releases", () => {
  const AGY = agentToolDefinition("antigravity_acp");
  const URL =
    "https://github.com/google-antigravity/antigravity-cli/releases/download/v1.6.0/agy_cli_linux_x64.tar.gz";

  function release(overrides: Record<string, unknown> = {}): unknown {
    return {
      tag_name: "v1.6.0",
      draft: false,
      prerelease: false,
      assets: [
        {
          name: "agy_cli_linux_x64.tar.gz",
          digest: DIGEST,
          browser_download_url: URL,
        },
      ],
      ...overrides,
    };
  }

  it.each([
    ["no tag", { tag_name: 1 }],
    ["a draft", { draft: true }],
    ["no assets", { assets: "none" }],
    ["a missing asset", { assets: [{ name: "other" }] }],
    [
      "a bad digest",
      {
        assets: [
          {
            name: "agy_cli_linux_x64.tar.gz",
            digest: "sha256:1",
            browser_download_url: URL,
          },
        ],
      },
    ],
    [
      "no digest",
      {
        assets: [
          { name: "agy_cli_linux_x64.tar.gz", browser_download_url: URL },
        ],
      },
    ],
    [
      "another address",
      {
        assets: [
          {
            name: "agy_cli_linux_x64.tar.gz",
            digest: DIGEST,
            browser_download_url: "https://x.test/a",
          },
        ],
      },
    ],
  ])("fails the check for %s", async (_, overrides) => {
    system("linux", "x64");
    expect(
      await checkWith(respond(release(overrides))).latest(AGY, SIGNAL),
    ).toEqual({ ok: false, failure: "failed" });
  });
});

describe("AgentToolReleaseCheck runtime releases", () => {
  it("delegates node and python sources to their readers", async () => {
    system("linux", "x64");
    const node = checkWith(respond([]));
    expect(await node.latest(agentToolDefinition("node"), SIGNAL)).toEqual({
      ok: false,
      failure: "incompatible",
    });
    const python = checkWith(respond({}));
    expect(await python.latest(agentToolDefinition("python"), SIGNAL)).toEqual({
      ok: false,
      failure: "incompatible",
    });
  });
});

describe("AgentToolReleaseCheck newestInRange", () => {
  function registry(versions: unknown): unknown {
    return { versions };
  }

  function router(versions: unknown): Fetcher {
    return vi.fn<typeof fetch>().mockImplementation((input) => {
      const url = String(input);
      const body = url.endsWith("/%40openai/codex")
        ? registry(versions)
        : manifest({ version: url.split("/").at(-1) });
      return Promise.resolve(new Response(JSON.stringify(body)));
    });
  }

  it("resolves the newest supported version inside the range", async () => {
    const fetcher = router({
      "0.161.0": {},
      "0.165.0": {},
      "0.169.0": {},
      "0.170.0": {},
      "0.170.1-rc": {},
      "0.100.0": {},
    });
    const outcome = await checkWith(fetcher).newestInRange(
      CODEX,
      ">=0.160.0",
      SIGNAL,
    );
    expect(outcome.ok && outcome.release.version).toBe("0.170.0");
  });

  it("reports no match as incompatible, also without versions", async () => {
    expect(
      await checkWith(router({ "0.161.0": {} })).newestInRange(
        CODEX,
        "^9.0.0",
        SIGNAL,
      ),
    ).toEqual({ ok: false, failure: "incompatible" });
    expect(
      await checkWith(router("none")).newestInRange(CODEX, "^0.165.0", SIGNAL),
    ).toEqual({ ok: false, failure: "incompatible" });
  });

  it("fails for a source that is not npm", async () => {
    expect(
      await checkWith(respond({})).newestInRange(
        agentToolDefinition("node"),
        "^1.0.0",
        SIGNAL,
      ),
    ).toEqual({ ok: false, failure: "failed" });
  });

  it("maps a network error and rethrows an unexpected one", async () => {
    const down = vi.fn<typeof fetch>().mockRejectedValue(new Error("down"));
    expect(
      await checkWith(down).newestInRange(CODEX, "^1.0.0", SIGNAL),
    ).toEqual({ ok: false, failure: "unreachable" });
    const odd = vi.fn<typeof fetch>().mockResolvedValue({
      status: 200,
      ok: true,
      text: () => Promise.resolve(5),
    } as unknown as Response);
    await expect(
      checkWith(odd).newestInRange(CODEX, "^1.0.0", SIGNAL),
    ).rejects.toThrow(TypeError);
  });
});
