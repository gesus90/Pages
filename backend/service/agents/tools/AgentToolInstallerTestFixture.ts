import { vi } from "vitest";

import { AgentToolInstaller } from "./AgentToolInstaller";

import type { CliLocator } from "@/backend/agents/cli/CliLocator";
import type { CliProcessRunner } from "@/backend/agents/cli/CliProcessRunner";
import type { CliProcessResult } from "@/backend/agents/cli/CliContracts";
import type {
  AgentToolLocation,
  AgentToolRelease,
  AgentToolStorage,
} from "./AgentToolContracts";

/** The private home the storage double returns. */
export const INSTALLER_HOME = {
  root: "/root/probe",
  home: "/root/probe/home",
  config: "/root/probe/config",
  work: "/root/probe/work",
};

/** A successful process result with the given output. */
export function processResult(
  overrides: Partial<CliProcessResult> = {},
): CliProcessResult {
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    errorCode: null,
    ...overrides,
  };
}

/** A managed candidate generation below the tools directory. */
export function candidateLocation(
  overrides: Partial<AgentToolLocation> = {},
): AgentToolLocation {
  return {
    file: "/root/t/releases/g/bin/tool",
    source: "managed",
    release: "/root/t/releases/g",
    version: "1.0.0",
    ...overrides,
  };
}

/** An exact release with its proof. */
export function installerRelease(
  overrides: Partial<AgentToolRelease> = {},
): AgentToolRelease {
  return {
    version: "1.2.3",
    integrity: "sha512-proof",
    archiveUrl: null,
    dependencies: {},
    ...overrides,
  };
}

/** An installer with doubles for storage, locator, runner and resolver. */
export function installerFixture(): {
  readonly installer: AgentToolInstaller;
  readonly run: ReturnType<typeof vi.fn<CliProcessRunner["run"]>>;
  readonly locate: ReturnType<typeof vi.fn<CliLocator["locate"]>>;
  readonly resolve: ReturnType<typeof vi.fn>;
  readonly files: AgentToolStorage;
} {
  const files: AgentToolStorage = {
    root: "/root",
    home: vi.fn(() => Promise.resolve(INSTALLER_HOME)),
    current: vi.fn(),
    candidate: vi.fn(),
    activate: vi.fn(),
    previous: vi.fn(),
    discard: vi.fn(),
    remove: vi.fn(),
    readEnabled: vi.fn(),
    writeEnabled: vi.fn(),
  };
  const run = vi.fn<CliProcessRunner["run"]>(() =>
    Promise.resolve(processResult()),
  );
  const locate = vi.fn<CliLocator["locate"]>(() =>
    Promise.resolve({ found: true, path: "/usr/bin/npm" }),
  );
  const resolve = vi.fn().mockResolvedValue(null);
  const installer = new AgentToolInstaller({
    files,
    locator: { locate },
    runner: { run },
    resolve,
  });
  return { installer, run, locate, resolve, files };
}
