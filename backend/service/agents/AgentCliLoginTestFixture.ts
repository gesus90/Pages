import { vi } from "vitest";

import { AgentCliRuntime } from "@/backend/agents/cli/AgentCliRuntime";
import { AgentCredentialStore } from "@/backend/agents/cli/AgentCredentialStore";
import { CliLocator } from "@/backend/agents/cli/CliLocator";
import { CliProcessRunner } from "@/backend/agents/cli/CliProcessRunner";
import { OpenCodeCli } from "@/backend/agents/cli/OpenCodeCli";
import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";
import { AgentCatalogRepository } from "@/backend/database/repositories/agent/AgentCatalogRepository";

import { AgentCliLoginService } from "./AgentCliLoginService";
import { AgentOperationRegistry } from "./AgentOperationRegistry";

import type {
  CliHome,
  CliLoginAdapter,
  CliLoginChallenge,
  CliProcessResult,
  CliRunningProcess,
} from "@/backend/agents/cli/CliContracts";
import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";
import type { AgentErrorCode } from "@/backend/error/AgentErrors";
import type { AccountAccess } from "@/definition/Authorization";

/** Builds an object of a class without running its constructor. */
function fakeOf<T extends object>(
  type: { readonly prototype: T },
  members: Partial<T>,
): T {
  return Object.assign(Object.create(type.prototype), members);
}

/** An administrator in administration mode. */
export const ADMIN: AccountAccess = {
  userId: "admin",
  role: null,
  isAdmin: true,
  mode: "admin",
  firstName: "A",
  lastName: "B",
  isActive: true,
  departments: [],
  managedDepartments: [],
  allDepartments: true,
  allProjects: true,
  hasHadDepartment: false,
};

/** A second administrator, who did not start a login. */
export const OTHER_ADMIN: AccountAccess = { ...ADMIN, userId: "other" };

/** The credential folders of a connection. */
export const SHARED_HOME: CliHome = {
  root: "/credentials/c1",
  home: "/credentials/c1/home",
  config: "/credentials/c1/config",
  work: "/credentials/c1/work",
};

/** The staging folders of a login that keeps the valid account until confirmed. */
export const STAGED_HOME: CliHome = {
  root: "/credentials/c1-login",
  home: "/credentials/c1-login/home",
  config: "/credentials/c1-login/config",
  work: "/credentials/c1-login/work",
};

/**
 * Builds a connection record of a CLI provider.
 * @param overrides - Fields the scenario changes.
 * @returns The record.
 */
export function cliRecord(
  overrides: Partial<AgentConnectionRecord> = {},
): AgentConnectionRecord {
  return {
    isActive: true,
    id: "c1",
    name: "Connection",
    provider: "claude_code",
    hasApiKey: false,
    testModel: null,
    reasoningEffort: null,
    cliLoggedInAt: null,
    cliAccountLabel: null,
    updatedAt: "2026-01-01",
    ...overrides,
  };
}

/** A login process the scenario ends itself. */
export interface PendingProcess {
  readonly process: CliRunningProcess;
  readonly cancel: ReturnType<typeof vi.fn<CliRunningProcess["cancel"]>>;
  readonly write: ReturnType<typeof vi.fn<CliRunningProcess["write"]>>;
}

/**
 * Builds a login process that ends when it is cancelled or finished.
 * @returns The process with its controls.
 */
export function pendingProcess(): PendingProcess {
  const ends: ((result: CliProcessResult) => void)[] = [];
  const completed = new Promise<CliProcessResult>((resolve) => {
    ends.push(resolve);
  });
  const cancel = vi.fn<CliRunningProcess["cancel"]>((code: AgentErrorCode) => {
    for (const end of ends)
      end({ exitCode: null, stdout: "", stderr: "", errorCode: code });
  });
  const write = vi.fn<CliRunningProcess["write"]>(() => true);
  return {
    process: { completed, cancel, write },
    cancel,
    write,
  };
}

/** The service together with the fakes it talks to. */
export interface Harness {
  readonly service: AgentCliLoginService;
  readonly operations: AgentOperationRegistry;
  readonly find: ReturnType<typeof vi.fn<AgentConnectionRepository["find"]>>;
  readonly setCliAccount: ReturnType<
    typeof vi.fn<AgentConnectionRepository["setCliAccount"]>
  >;
  readonly invalidate: ReturnType<
    typeof vi.fn<AgentCatalogRepository["invalidate"]>
  >;
  readonly store: {
    readonly isBound: ReturnType<typeof vi.fn<AgentCredentialStore["isBound"]>>;
    readonly paths: ReturnType<typeof vi.fn<AgentCredentialStore["paths"]>>;
    readonly loginPaths: ReturnType<
      typeof vi.fn<AgentCredentialStore["loginPaths"]>
    >;
    readonly prepareLogin: ReturnType<
      typeof vi.fn<AgentCredentialStore["prepareLogin"]>
    >;
    readonly adoptLogin: ReturnType<
      typeof vi.fn<AgentCredentialStore["adoptLogin"]>
    >;
    readonly discardLogin: ReturnType<
      typeof vi.fn<AgentCredentialStore["discardLogin"]>
    >;
    readonly prepare: ReturnType<typeof vi.fn<AgentCredentialStore["prepare"]>>;
    readonly secure: ReturnType<typeof vi.fn<AgentCredentialStore["secure"]>>;
  };
  readonly runtime: {
    readonly loginAdapter: ReturnType<
      typeof vi.fn<AgentCliRuntime["loginAdapter"]>
    >;
    readonly openCode: ReturnType<typeof vi.fn<AgentCliRuntime["openCode"]>>;
    readonly cleanup: ReturnType<typeof vi.fn<AgentCliRuntime["cleanup"]>>;
  };
  readonly locator: {
    readonly list: ReturnType<typeof vi.fn<CliLocator["list"]>>;
    readonly find: ReturnType<typeof vi.fn<CliLocator["find"]>>;
  };
  readonly runnerShutdown: ReturnType<
    typeof vi.fn<CliProcessRunner["shutdown"]>
  >;
  readonly loadAfterAccess: ReturnType<
    typeof vi.fn<(id: string) => Promise<void>>
  >;
  readonly adapter: {
    readonly version: ReturnType<typeof vi.fn<CliLoginAdapter["version"]>>;
    readonly readStatus: ReturnType<
      typeof vi.fn<CliLoginAdapter["readStatus"]>
    >;
    readonly startLogin: ReturnType<
      typeof vi.fn<CliLoginAdapter["startLogin"]>
    >;
    readonly loginError: ReturnType<
      typeof vi.fn<CliLoginAdapter["loginError"]>
    >;
  };
  readonly openCodeCli: {
    readonly version: ReturnType<typeof vi.fn<OpenCodeCli["version"]>>;
    readonly storeKey: ReturnType<typeof vi.fn<OpenCodeCli["storeKey"]>>;
    readonly readStatus: ReturnType<typeof vi.fn<OpenCodeCli["readStatus"]>>;
  };
  readonly loginAdapter: CliLoginAdapter;
  /** The challenge callback the service handed to the last started login. */
  readonly challenge: { show: (challenge: CliLoginChallenge) => void };
}

/** The login adapter of the harness, with its mocks. */
function createAdapter(): {
  readonly adapter: Harness["adapter"];
  readonly loginAdapter: CliLoginAdapter;
} {
  const adapter = {
    version: vi.fn<CliLoginAdapter["version"]>(async () => ({
      ok: true,
      detail: {},
    })),
    readStatus: vi.fn<CliLoginAdapter["readStatus"]>(async () => ({
      outcome: { ok: true, detail: {} },
      accountLabel: "label",
    })),
    startLogin: vi.fn<CliLoginAdapter["startLogin"]>(),
    loginError: vi.fn<CliLoginAdapter["loginError"]>(() => "login_failed"),
  };
  const loginAdapter: CliLoginAdapter = {
    provider: "claude_code",
    runTest: vi.fn(),
    listModels: vi.fn(),
    logout: vi.fn(),
    ...adapter,
  };
  return { adapter, loginAdapter };
}

/**
 * Builds the login service on fakes that succeed by default.
 * @returns The service with its fakes.
 */
export function createHarness(): Harness {
  const challenge: Harness["challenge"] = {
    show: vi.fn<(challenge: CliLoginChallenge) => void>(),
  };
  const find = vi.fn<AgentConnectionRepository["find"]>(async () =>
    cliRecord(),
  );
  const setCliAccount = vi.fn<AgentConnectionRepository["setCliAccount"]>(
    async () => {},
  );
  const invalidate = vi.fn<AgentCatalogRepository["invalidate"]>(
    async () => {},
  );
  const store = {
    isBound: vi.fn<AgentCredentialStore["isBound"]>(() => false),
    paths: vi.fn<AgentCredentialStore["paths"]>(() => SHARED_HOME),
    loginPaths: vi.fn<AgentCredentialStore["loginPaths"]>(() => STAGED_HOME),
    prepareLogin: vi.fn<AgentCredentialStore["prepareLogin"]>(
      async () => STAGED_HOME,
    ),
    adoptLogin: vi.fn<AgentCredentialStore["adoptLogin"]>(async () => {}),
    discardLogin: vi.fn<AgentCredentialStore["discardLogin"]>(async () => {}),
    prepare: vi.fn<AgentCredentialStore["prepare"]>(async () => STAGED_HOME),
    secure: vi.fn<AgentCredentialStore["secure"]>(async () => {}),
  };
  const { adapter, loginAdapter } = createAdapter();
  const openCodeCli = {
    version: vi.fn<OpenCodeCli["version"]>(async () => ({
      ok: true,
      detail: {},
    })),
    storeKey: vi.fn<OpenCodeCli["storeKey"]>(async () => {}),
    readStatus: vi.fn<OpenCodeCli["readStatus"]>(async () => ({
      outcome: { ok: true, detail: {} },
      accountLabel: "zai",
    })),
  };
  const runtime = {
    loginAdapter: vi.fn<AgentCliRuntime["loginAdapter"]>(
      async () => loginAdapter,
    ),
    openCode: vi.fn<AgentCliRuntime["openCode"]>(async () =>
      fakeOf(OpenCodeCli, openCodeCli),
    ),
    cleanup: vi.fn<AgentCliRuntime["cleanup"]>(async () => {}),
  };
  const locator = {
    list: vi.fn<CliLocator["list"]>(),
    find: vi.fn<CliLocator["find"]>(async () => ({
      found: true,
      path: "/usr/bin/claude",
    })),
  };
  const runnerShutdown = vi.fn<CliProcessRunner["shutdown"]>(async () => {});
  const loadAfterAccess = vi.fn<(id: string) => Promise<void>>(async () => {});
  const operations = new AgentOperationRegistry();
  const service = new AgentCliLoginService({
    repository: fakeOf(AgentConnectionRepository, {
      find,
      setCliAccount,
      catalogs: () => fakeOf(AgentCatalogRepository, { invalidate }),
    }),
    store: fakeOf(AgentCredentialStore, store),
    runtime: fakeOf(AgentCliRuntime, runtime),
    locator: fakeOf(CliLocator, locator),
    runner: fakeOf(CliProcessRunner, { shutdown: runnerShutdown }),
    operations,
    catalog: { loadAfterAccess },
  });
  return {
    service,
    operations,
    find,
    setCliAccount,
    invalidate,
    store,
    runtime,
    locator,
    runnerShutdown,
    loadAfterAccess,
    adapter,
    loginAdapter,
    openCodeCli,
    challenge,
  };
}
