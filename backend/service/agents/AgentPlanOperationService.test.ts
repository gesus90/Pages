import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentPlanOperationService } from "./AgentPlanOperationService";

import type { AgentIdentity } from "@/definition/McpAuthorization";

const commandWrite = vi.hoisted(() => vi.fn());
const readsRead = vi.hoisted(() => vi.fn());
const writesWrite = vi.hoisted(() => vi.fn());
const readPlanResources = vi.hoisted(() => vi.fn());
const startRecoveredPlanRun = vi.hoisted(() => vi.fn());
const constructed = vi.hoisted(() => ({ writes: [] as unknown[] }));

vi.mock("@/backend/agents/AgentPlanContentDigest", () => ({
  planContentDigest: (parts: string[]) => parts.join(":"),
}));
vi.mock("@/definition/PagesAgentOperations", () => ({
  PAGES_AGENT_LIMITS: { responseBytes: 100 },
}));
vi.mock("@/definition/AgentPlanOperations", () => ({
  AGENT_PLAN_COMMAND_OPERATIONS: ["plans.command"],
  AGENT_PLAN_RECOVERY_COMMAND_OPERATIONS: [
    "plans.run.recovery.release",
    "plans.run.recovery.restart",
    "plans.run.recovery.resume",
  ],
  AGENT_PLAN_READ_OPERATIONS: [
    "plans.read",
    "plans.control.read",
    "plans.run.recovery.read",
    "plans.run.diagnostics.read",
    "plans.run.session.events.read",
    "plans.run.checkpoint.read",
    "plans.run.logs.read",
  ],
  AGENT_PLAN_WRITE_OPERATIONS: ["plans.write"],
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("./AgentPlanCommandOperations", () => ({
  AgentPlanCommandOperations: class {
    public readonly write = commandWrite;
  },
}));
vi.mock("./AgentPlanReadOperations", () => ({
  AgentPlanReadOperations: class {
    public readonly read = readsRead;
  },
}));
vi.mock("./AgentPlanWriteOperations", () => ({
  AgentPlanWriteOperations: class {
    public readonly write = writesWrite;
    public constructor(dependencies: unknown) {
      constructed.writes.push(dependencies);
    }
  },
}));
vi.mock("./AgentPlanResourceReads", () => ({ readPlanResources }));
vi.mock("./AgentPlanRecoveryStartOperation", () => ({ startRecoveredPlanRun }));
vi.mock("./AgentPlanOperationErrors", () => ({
  translatePlanError: (error: unknown) => ({ translated: error }),
}));

interface Fixture {
  readonly service: AgentPlanOperationService;
  readonly plans: { run: ReturnType<typeof vi.fn> };
  readonly recovery: { control: ReturnType<typeof vi.fn> };
}

const user = { userId: "user" } as unknown as AgentIdentity;
const runner = {
  userId: "user",
  run: { runId: "r" },
} as unknown as AgentIdentity;

const NO_DATABASE: object = {};

function build(withResources: boolean): Fixture {
  const plans = { run: vi.fn() };
  const recovery = { control: vi.fn() };
  const resources = withResources
    ? { plans, recovery, templates: "templates" }
    : undefined;
  const service = new AgentPlanOperationService({
    database: NO_DATABASE as never,
    resources: resources as never,
    plans: plans as never,
  });
  return { service, plans, recovery };
}

function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("resolved");
    },
    (error: unknown) => (error as { translated: unknown }).translated,
  );
}

beforeEach(() => {
  for (const mock of [commandWrite, readsRead, writesWrite])
    mock.mockReset().mockResolvedValue("result");
  readPlanResources.mockReset().mockResolvedValue(null);
  startRecoveredPlanRun.mockReset().mockResolvedValue("started");
});

describe("AgentPlanOperationService", () => {
  it("passes the templates of the resources to the writes", () => {
    build(true);
    build(false);
    expect(constructed.writes.at(-2)).toMatchObject({ templates: "templates" });
    expect(constructed.writes.at(-1)).toMatchObject({ templates: undefined });
  });

  it("returns null for a name another service owns", async () => {
    const { service } = build(true);
    await expect(service.handle(user, "other", undefined)).resolves.toBeNull();
    await expect(service.handle(user, 5, undefined)).resolves.toBeNull();
  });

  it("runs a command only for a person and with resources", async () => {
    const { service } = build(true);
    await expect(
      service.handle(user, "plans.command", undefined),
    ).resolves.toEqual({
      apiVersion: "1",
      result: "result",
    });
    expect(commandWrite).toHaveBeenCalledWith("user", "plans.command", {});
    expect(
      await failure(service.handle(runner, "plans.command", {})),
    ).toMatchObject({
      code: "FORBIDDEN",
    });
    const bare = build(false).service;
    await expect(bare.handle(user, "plans.command", {})).resolves.toBeNull();
  });

  it("keeps personal evidence from a run credential", async () => {
    const { service } = build(true);
    for (const operation of [
      "plans.run.recovery.read",
      "plans.run.diagnostics.read",
      "plans.run.session.events.read",
      "plans.run.checkpoint.read",
      "plans.run.logs.read",
    ])
      expect(
        await failure(service.handle(runner, operation, {})),
      ).toMatchObject({
        code: "FORBIDDEN",
      });
    expect(
      await failure(
        service.handle(runner, "plans.control.read", {
          includeStartRejections: true,
        }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
    await expect(
      service.handle(runner, "plans.control.read", undefined),
    ).resolves.toBe("result");
    await expect(service.handle(runner, "plans.read", {})).resolves.toBe(
      "result",
    );
  });

  it("answers a resource read and refuses an oversized response", async () => {
    const { service } = build(true);
    readPlanResources.mockResolvedValueOnce({ small: true });
    await expect(
      service.handle(user, "plans.resource", undefined),
    ).resolves.toEqual({
      apiVersion: "1",
      result: { small: true },
    });
    readPlanResources.mockResolvedValueOnce({ big: "x".repeat(200) });
    expect(
      await failure(service.handle(user, "plans.resource", {})),
    ).toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
    });
  });

  it("does not read resources without them", async () => {
    const { service } = build(false);
    await expect(service.handle(user, "plans.read", undefined)).resolves.toBe(
      "result",
    );
    expect(readPlanResources).not.toHaveBeenCalled();
    await expect(service.handle(user, "plans.write", undefined)).resolves.toBe(
      "result",
    );
    expect(writesWrite).toHaveBeenCalledWith("user", "plans.write", {});
  });

  it("translates every failure", async () => {
    const { service } = build(true);
    readsRead.mockRejectedValue(new Error("x"));
    expect(
      await failure(service.handle(user, "plans.read", {})),
    ).toBeInstanceOf(Error);
  });
});

describe("AgentPlanOperationService recovery", () => {
  describe("start and refusal", () => {
    it("refuses a run credential and missing resources", async () => {
      const { service } = build(true);
      expect(
        await failure(service.handle(runner, "plans.run.recovery.restart", {})),
      ).toMatchObject({ code: "FORBIDDEN" });
      const bare = build(false).service;
      expect(
        await failure(bare.handle(user, "plans.run.recovery.restart", {})),
      ).toMatchObject({
        details: { reason: "plan_recovery_action_unavailable" },
      });
    });

    it("starts a recovered run as restart or resume", async () => {
      const { service } = build(true);
      await expect(
        service.handle(user, "plans.run.recovery.restart", { a: 1 }),
      ).resolves.toEqual({ apiVersion: "1", result: "started" });
      expect(startRecoveredPlanRun).toHaveBeenLastCalledWith(
        expect.anything(),
        "user",
        "restart",
        { a: 1 },
      );
      await service.handle(user, "plans.run.recovery.resume", {});
      expect(startRecoveredPlanRun).toHaveBeenLastCalledWith(
        expect.anything(),
        "user",
        "resume",
        {},
      );
    });

    const release = {
      operationId: "op",
      planId: "plan",
      runId: "run",
    };

    it("releases a run", async () => {
      const { service, plans, recovery } = build(true);
      plans.run.mockResolvedValue({ planId: "plan" });
      recovery.control.mockResolvedValue({
        outcome: "released",
        commandId: "c",
        revision: 4,
      });
      await expect(
        service.handle(user, "plans.run.recovery.release", release),
      ).resolves.toEqual({
        apiVersion: "1",
        result: {
          planId: "plan",
          runId: "run",
          commandId: "c",
          recoveryRevision: 4,
          outcome: "released",
        },
      });
      expect(recovery.control).toHaveBeenCalledWith("user", "run", {
        action: "release",
        idempotencyKey: "agent-api-release:op",
      });
    });

    it("refuses a release for another plan, without recovery and without outcome", async () => {
      const { service, plans, recovery } = build(true);
      plans.run.mockResolvedValue({ planId: "other" });
      expect(
        await failure(
          service.handle(user, "plans.run.recovery.release", release),
        ),
      ).toMatchObject({ code: "NOT_FOUND" });
      plans.run.mockResolvedValue({ planId: "plan" });
      recovery.control.mockResolvedValue({ outcome: "kept" });
      expect(
        await failure(
          service.handle(user, "plans.run.recovery.release", release),
        ),
      ).toMatchObject({
        details: { reason: "plan_recovery_action_unavailable" },
      });
      const partial: object = { plans: { run: plans.run } };
      const noRecovery = new AgentPlanOperationService({
        database: NO_DATABASE as never,
        resources: partial as never,
        plans: plans as never,
      });
      expect(
        await failure(
          noRecovery.handle(user, "plans.run.recovery.release", release),
        ),
      ).toMatchObject({
        details: { reason: "plan_recovery_action_unavailable" },
      });
    });
  });
});
