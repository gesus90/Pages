import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { McpAuthorizationError } from "@/backend/error/McpAuthorizationError";
import { logCaughtError } from "@/backend/logging/Logger";
import { withDatabaseWork } from "@/backend/database/executor/DatabaseWorkContext";

import { PagesAgentApiService } from "./PagesAgentApiService";
import { sessionOperations } from "./mcp/AgentOperationCatalog";

import type {
  AgentIdentity,
  AgentRunScope,
} from "@/definition/McpAuthorization";

vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  currentDatabaseWork: vi.fn(() => ({ workClass: "request" })),
  withDatabaseWork: vi.fn((context: unknown, work: () => unknown) => work()),
}));
vi.mock("@/backend/logging/LoggedOperation", () => ({
  loggedOperation: vi.fn(
    (component: string, operation: string, work: () => unknown) => work(),
  ),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
}));
vi.mock("./mcp/AgentOperationCatalog", () => ({
  PROJECT_NAMES_OPERATION: "projects.names.list",
  ownerOperations: vi.fn(() => ["known.operation"]),
  sessionOperations: vi.fn(),
}));

function scope(overrides: Partial<AgentRunScope> = {}): AgentRunScope {
  return {
    operations: [],
    reach: "full",
    runId: "r1",
    stepId: "s1",
    tickets: [{ id: "tid", key: "ABC-1" }],
    ...overrides,
  };
}

function identity(overrides: Partial<AgentIdentity> = {}): AgentIdentity {
  return {
    isAdmin: false,
    permissions: [],
    run: scope(),
    userId: "u1",
    ...overrides,
  };
}

function allow(...operations: string[]): void {
  vi.mocked(sessionOperations).mockReturnValue(operations as never);
}

interface Harness {
  readonly operations: {
    readonly handle: Mock;
    readonly prepareUpload: Mock;
  };
  readonly projects: { readonly listNames: Mock };
  readonly runs: { readonly verify: Mock };
  readonly service: PagesAgentApiService;
}

function build(
  resolved: AgentIdentity | null,
  capabilities: Record<string, unknown> | null,
): Harness {
  const runs = { verify: vi.fn().mockResolvedValue(resolved) };
  const projects = { listNames: vi.fn().mockResolvedValue(["P"]) };
  const operations = {
    handle: vi.fn().mockResolvedValue({ apiVersion: "1", result: "ok" }),
    prepareUpload: vi.fn().mockResolvedValue({ apiVersion: "1", result: "up" }),
  };
  const named = capabilities === null ? null : { runs, ...capabilities };
  const service = new PagesAgentApiService(
    projects as never,
    operations as never,
    (named ?? runs) as never,
  );

  return { operations, projects, runs, service };
}

function create(resolved: AgentIdentity | null = identity()): Harness {
  return build(resolved, null);
}

function createNamed(
  capabilities: Record<string, unknown>,
  resolved: AgentIdentity = identity(),
): Harness {
  return build(resolved, capabilities);
}

beforeEach(() => {
  vi.clearAllMocks();
  allow();
});

describe("PagesAgentApiService credentials", () => {
  it("rejects every token without a credential service", async () => {
    const empty = {};
    const service = new PagesAgentApiService(empty as never, empty as never);

    await expect(service.verify("t")).rejects.toBeInstanceOf(
      McpAuthorizationError,
    );
  });

  it("rejects a token the credential service does not know", async () => {
    const { service } = create(null);

    await expect(service.verify("t")).rejects.toMatchObject({
      status: 401,
    });
  });

  it("accepts the credential service as named capability", async () => {
    const { service } = createNamed({});

    await expect(service.verify("t")).resolves.toMatchObject({ userId: "u1" });
  });
});

describe("PagesAgentApiService.handle", () => {
  it("rejects an identity without a run scope", async () => {
    const { service } = create(identity({ run: undefined }));

    await expect(
      service.handle("t", { operation: "x" }),
    ).rejects.toBeInstanceOf(McpAuthorizationError);
  });

  it("labels the database work with a catalog operation only", async () => {
    allow("verify");
    const { service } = create();

    await service
      .handle("t", { operation: "known.operation" })
      .catch(() => null);
    await service.handle("t", { operation: "evil" }).catch(() => null);
    await service.handle("t", { operation: 5 }).catch(() => null);

    const origins = vi
      .mocked(withDatabaseWork)
      .mock.calls.map(([context]) => context.origin);
    expect(origins).toEqual([
      "agent_api:known.operation",
      "agent_api",
      "agent_api",
    ]);
  });

  it("answers verify with the identity and the tools", async () => {
    allow("a", "b");
    const { service } = create();

    await expect(service.handle("t", { operation: "verify" })).resolves.toEqual(
      {
        apiVersion: "1",
        identity: { isAdmin: false, permissions: [], userId: "u1" },
        tools: ["a", "b"],
      },
    );
  });

  it("refuses an operation outside the session", async () => {
    const { service } = create();

    await expect(service.handle("t", { operation: "x" })).rejects.toMatchObject(
      {
        code: "FORBIDDEN",
      },
    );
  });

  it("explains a refusal to management", async () => {
    const { service } = create(identity({ isManagement: true }));

    await expect(
      service.handle("t", { operation: "admin.roles.set" }),
    ).rejects.toMatchObject({ details: { reason: "role_grant" } });
    await expect(
      service.handle("t", { operation: "other" }),
    ).rejects.toMatchObject({ details: { reason: "core_system" } });
    await expect(service.handle("t", { operation: 3 })).rejects.toMatchObject({
      details: { reason: "core_system" },
    });
  });

  it("dispatches an ordinary operation to the router", async () => {
    allow("ticket.read");
    const { operations, service } = create();

    await expect(
      service.handle("t", { operation: "ticket.read" }),
    ).resolves.toEqual({ apiVersion: "1", result: "ok" });
    expect(operations.handle).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1" }),
      { operation: "ticket.read" },
    );
  });

  it("re-verifies the credential for imports", async () => {
    allow("wiki.import.apply");
    const { operations, runs, service } = create();

    await service.handle("t", { operation: "wiki.import.apply" });
    const reverify = operations.handle.mock
      .calls[0]?.[2] as () => Promise<unknown>;
    await reverify();

    expect(runs.verify).toHaveBeenCalledTimes(2);
  });
});

describe("PagesAgentApiService ticket reach", () => {
  const limited = identity({ run: scope({ reach: "tickets" }) });

  it("refuses calls without a ticket of the node", async () => {
    allow("ticket.read");
    const { service } = create(limited);

    for (const parameters of [
      undefined,
      null,
      {},
      { ticketId: 5 },
      { ticketId: "a b" },
      { ticketId: "other" },
      { ticketId: "XYZ-9" },
    ]) {
      await expect(
        service.handle("t", { operation: "ticket.read", parameters }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("accepts a ticket by identifier or key", async () => {
    allow("ticket.read");
    const { operations, service } = create(limited);

    await service.handle("t", {
      operation: "ticket.read",
      parameters: { ticketId: "tid" },
    });
    await service.handle("t", {
      operation: "ticket.read",
      parameters: { ticketId: "abc-1" },
    });

    expect(operations.handle).toHaveBeenCalledTimes(2);
  });
});

describe("PagesAgentApiService step operations", () => {
  it("reports the step result and the progress", async () => {
    allow("run.step.report", "run.step.progress");
    const stepReports = { report: vi.fn().mockResolvedValue("r") };
    const stepProgress = {
      pendingNotice: vi.fn(),
      update: vi.fn().mockResolvedValue("p"),
    };
    const { service } = createNamed({ stepProgress, stepReports });

    await expect(
      service.handle("t", { operation: "run.step.report", parameters: 1 }),
    ).resolves.toEqual({ apiVersion: "1", result: "r" });
    await expect(
      service.handle("t", { operation: "run.step.progress", parameters: 2 }),
    ).resolves.toEqual({ apiVersion: "1", result: "p" });
    expect(stepProgress.pendingNotice).not.toHaveBeenCalled();
  });

  it("refuses them without the services", async () => {
    allow("run.step.report", "run.step.progress");
    const { service } = create();

    await expect(
      service.handle("t", { operation: "run.step.report" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      service.handle("t", { operation: "run.step.progress" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("calls the swarm service", async () => {
    allow("run.swarm.status");
    const swarms = { handle: vi.fn().mockResolvedValue("s") };
    const { service } = createNamed({ swarms });

    await expect(
      service.handle("t", { operation: "run.swarm.status", parameters: 1 }),
    ).resolves.toEqual({ apiVersion: "1", result: "s" });
    expect(swarms.handle).toHaveBeenCalledWith(
      expect.objectContaining({ runId: "r1" }),
      "run.swarm.status",
      1,
    );
  });

  it("refuses a swarm call without the service", async () => {
    allow("run.swarm.status");
    const { service } = create();

    await expect(
      service.handle("t", { operation: "run.swarm.status" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("PagesAgentApiService pending notice", () => {
  it("adds the notice to an ordinary answer", async () => {
    allow("ticket.read", "verify");
    const stepProgress = {
      pendingNotice: vi.fn().mockResolvedValue("write a list"),
    };
    const { service } = createNamed({ stepProgress });

    await expect(
      service.handle("t", { operation: "ticket.read" }),
    ).resolves.toMatchObject({ notice: "write a list" });
    await service.handle("t", { operation: "verify" });
    expect(stepProgress.pendingNotice).toHaveBeenCalledTimes(1);
  });

  it("keeps the answer without a notice", async () => {
    allow("ticket.read");
    const stepProgress = {
      pendingNotice: vi.fn().mockResolvedValue(undefined),
    };
    const { service } = createNamed({ stepProgress });

    await expect(
      service.handle("t", { operation: "ticket.read" }),
    ).resolves.toEqual({ apiVersion: "1", result: "ok" });
  });

  it("logs a notice that cannot be read and keeps the answer", async () => {
    allow("ticket.read");
    const stepProgress = {
      pendingNotice: vi.fn().mockRejectedValue(new Error("x")),
    };
    const { service } = createNamed({ stepProgress });

    await expect(
      service.handle("t", { operation: "ticket.read" }),
    ).resolves.toEqual({ apiVersion: "1", result: "ok" });
    expect(logCaughtError).toHaveBeenCalledWith(
      "PagesAgentApiService",
      expect.any(Error),
      "warn",
    );
  });
});

describe("PagesAgentApiService work and project names", () => {
  it("routes ticket work to the gate", async () => {
    allow("ticket.work.read", "ticket.work.save");
    const workGate = { handle: vi.fn().mockResolvedValue("w") };
    const { service } = createNamed({ workGate });

    await expect(
      service.handle("t", { operation: "ticket.work.read", parameters: 1 }),
    ).resolves.toEqual({ apiVersion: "1", result: "w" });
    await service.handle("t", { operation: "ticket.work.save" });
    expect(workGate.handle).toHaveBeenCalledTimes(2);
  });

  it("refuses ticket work without the gate", async () => {
    allow("ticket.work.read", "ticket.work.save");
    const { service } = create();

    await expect(
      service.handle("t", { operation: "ticket.work.save" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      service.handle("t", { operation: "ticket.work.read" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lists project names for empty parameters only", async () => {
    allow("projects.names.list");
    const { projects, service } = create();

    for (const parameters of [undefined, {}]) {
      await expect(
        service.handle("t", { operation: "projects.names.list", parameters }),
      ).resolves.toEqual({ apiVersion: "1", projectNames: ["P"] });
    }
    expect(projects.listNames).toHaveBeenCalledWith("u1");

    for (const parameters of ["x", null, [], { a: 1 }]) {
      await expect(
        service.handle("t", { operation: "projects.names.list", parameters }),
      ).rejects.toBeInstanceOf(McpAuthorizationError);
    }
  });
});

describe("PagesAgentApiService assets", () => {
  it("prepares an upload through the router", async () => {
    allow("assets.upload.prepare");
    const { operations, service } = create();

    await expect(
      service.handle("t", {
        operation: "assets.upload.prepare",
        parameters: 1,
      }),
    ).resolves.toEqual({ apiVersion: "1", result: "up" });
    expect(operations.prepareUpload).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1" }),
      "t",
      1,
    );
  });

  it("prepares a download", async () => {
    allow("assets.download.prepare");
    const downloads = { prepare: vi.fn().mockResolvedValue("d") };
    const { service } = createNamed({ downloads });

    await expect(
      service.handle("t", { operation: "assets.download.prepare" }),
    ).resolves.toEqual({ apiVersion: "1", result: "d" });
  });

  it("refuses a download without the service", async () => {
    allow("assets.download.prepare");
    const { service } = create();

    await expect(
      service.handle("t", { operation: "assets.download.prepare" }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("publishes an upload through the capability only", async () => {
    const upload = vi.fn().mockResolvedValue({ id: "a" });
    const { service } = createNamed({ upload });
    const bytes = Buffer.from("x");

    await expect(service.uploadAsset("T-1", bytes)).resolves.toEqual({
      id: "a",
    });
    expect(upload).toHaveBeenCalledWith("T-1", bytes);
    await expect(
      create().service.uploadAsset("T-1", bytes),
    ).rejects.toBeInstanceOf(AgentOperationError);
  });
});

describe("PagesAgentApiService.downloadAsset", () => {
  function downloadsOf(digest = "d1"): Record<string, Mock> {
    return {
      consume: vi.fn().mockResolvedValue("bytes"),
      prepare: vi.fn().mockResolvedValue({ digest, ticket: "tk" }),
    };
  }

  it("consumes the prepared ticket", async () => {
    allow("assets.download.prepare");
    const downloads = downloadsOf();
    const { service } = createNamed({ downloads });

    await expect(service.downloadAsset("t", "link")).resolves.toBe("bytes");
    await expect(service.downloadAsset("t", "link", "d1")).resolves.toBe(
      "bytes",
    );
    expect(downloads.consume).toHaveBeenCalledWith("tk");
  });

  it("refuses a session without the download operation", async () => {
    allow();
    const { service } = createNamed({ downloads: downloadsOf() });

    await expect(service.downloadAsset("t", "link")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("serves an identity without a run scope", async () => {
    const { service } = createNamed(
      { downloads: downloadsOf() },
      identity({ run: undefined }),
    );

    await expect(service.downloadAsset("t", "link")).resolves.toBe("bytes");
  });

  it("refuses without the service and on a digest mismatch", async () => {
    allow("assets.download.prepare");

    await expect(
      create().service.downloadAsset("t", "link"),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(
      createNamed({ downloads: downloadsOf() }).service.downloadAsset(
        "t",
        "link",
        "other",
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
