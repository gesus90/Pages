import { describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import { TOOL_ENTRIES } from "@/definition/AgentTools/ToolCatalog";

import { RunnerManagedAccess } from "./RunnerManagedAccess";

import type { RunnerJob } from "@/definition/RunnerProtocol";
import type { RunnerPagesRequest } from "@/definition/RunnerPagesAccess";

type AccessDependencies = ConstructorParameters<typeof RunnerManagedAccess>[0];
type Request = RunnerPagesRequest["request"];
type Mock = ReturnType<typeof vi.fn<(...args: never[]) => unknown>>;

interface Doubles {
  readonly access: RunnerManagedAccess;
  readonly findRun: Mock;
  readonly requireUser: Mock;
  readonly requirePlan: Mock;
  readonly filesReceive: Mock;
  readonly githubContext: Mock;
  readonly readBody: Mock;
  readonly binary: Mock;
  readonly uploadTicket: Mock;
  readonly findConnection: Mock;
  readonly findSecret: Mock;
  readonly decrypt: Mock;
  readonly resolveBridge: Mock;
  readonly handle: Mock;
  readonly nativeCredentials: Mock;
}

function setup(): Doubles {
  const findRun = vi.fn().mockResolvedValue(runOf());
  const requireUser = vi.fn().mockResolvedValue(undefined);
  const requirePlan = vi.fn().mockResolvedValue({ canEdit: true });
  const filesReceive = vi.fn().mockResolvedValue("files");
  const githubContext = vi.fn().mockResolvedValue({ secrets: ["gh"] });
  const readBody = vi.fn().mockResolvedValue("body");
  const binary = vi.fn().mockResolvedValue("binary");
  const uploadTicket = vi.fn();
  const findConnection = vi.fn().mockResolvedValue({ provider: "openai" });
  const findSecret = vi.fn().mockResolvedValue("sealed-key");
  const decrypt = vi.fn((...args: [string, string]) =>
    args[1] === "sealed-key" ? "key-1" : "bearer-1",
  );
  const resolveBridge = vi.fn().mockResolvedValue("token-1");
  const handle = vi.fn().mockResolvedValue({ ok: true });
  const nativeCredentials = vi.fn();
  const dependencies = {
    files: { receive: filesReceive },
    github: { context: githubContext },
    nativeCredentials,
    readBody,
    binary,
    uploadTicket,
    connections: { find: findConnection, findSecretEncrypted: findSecret },
    access: { requireUser },
    cipher: { decrypt },
    runs: { find: findRun },
    plans: { require: requirePlan },
    bridges: { resolve: resolveBridge },
    api: async () => ({ handle }),
  } as unknown as AccessDependencies;
  return {
    access: new RunnerManagedAccess(dependencies),
    findRun,
    requireUser,
    requirePlan,
    filesReceive,
    githubContext,
    readBody,
    binary,
    uploadTicket,
    findConnection,
    findSecret,
    decrypt,
    resolveBridge,
    handle,
    nativeCredentials,
  };
}

function runOf(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "run-1",
    planId: "plan-1",
    userId: "owner",
    status: "running",
    stopRequested: false,
    steps: [{ id: "step", status: "running" }],
    ...overrides,
  };
}

function jobOf(overrides: Record<string, unknown> = {}): RunnerJob {
  return {
    jobId: "job-1",
    sessionId: "s",
    status: "running",
    plan: {
      managed: true,
      runId: "run-1",
      stepId: "step",
      attemptId: "attempt",
    },
    execution: { managed: { bridge: "sealed" }, program: { kind: "script" } },
    ...overrides,
  } as unknown as RunnerJob;
}

function jobWith(
  program: Record<string, unknown> | undefined,
  managed: Record<string, unknown> = {},
): RunnerJob {
  return jobOf({ execution: { managed, program } });
}

function request(value: Record<string, unknown>): Request {
  return value as unknown as Request;
}

function denied(code: string): { code: string } {
  return { code };
}

describe("RunnerManagedAccess owner checks", () => {
  it("answers a lease for an owned job", async () => {
    const doubles = setup();

    await expect(
      doubles.access.receive(jobOf(), request({ kind: "lease" })),
    ).resolves.toEqual({ active: true });
  });

  it("requires a managed binding and command", async () => {
    const doubles = setup();
    const lease = request({ kind: "lease" });

    for (const job of [
      jobOf({ plan: undefined }),
      jobOf({ plan: { runId: "run-1", stepId: "step" } }),
      jobOf({ execution: undefined }),
      jobOf({ execution: {} }),
    ])
      await expect(doubles.access.receive(job, lease)).rejects.toMatchObject(
        denied("plan_context_changed"),
      );
  });

  it("denies a missing, stopped or finished run", async () => {
    const doubles = setup();
    const lease = request({ kind: "lease" });

    for (const run of [
      null,
      runOf({ stopRequested: true }),
      runOf({ status: "completed" }),
    ]) {
      doubles.findRun.mockResolvedValueOnce(run);
      await expect(
        doubles.access.receive(jobOf(), lease),
      ).rejects.toMatchObject(denied("plan_access_denied"));
    }
  });

  it("accepts pausing and paused runs", async () => {
    const doubles = setup();
    const lease = request({ kind: "lease" });

    for (const status of ["pausing", "paused"]) {
      doubles.findRun.mockResolvedValueOnce(runOf({ status }));
      await expect(doubles.access.receive(jobOf(), lease)).resolves.toEqual({
        active: true,
      });
    }
  });

  it("requires the owner step to be running, also in loops", async () => {
    const doubles = setup();
    const lease = request({ kind: "lease" });
    const owned = jobOf({
      plan: {
        managed: true,
        runId: "run-1",
        stepId: "step",
        ownerStepId: "owner-step",
        attemptId: "a",
      },
    });

    doubles.findRun.mockResolvedValueOnce(
      runOf({ steps: [{ id: "step", status: "running" }] }),
    );
    await expect(doubles.access.receive(owned, lease)).rejects.toMatchObject(
      denied("plan_access_denied"),
    );
    doubles.findRun.mockResolvedValueOnce(
      runOf({
        steps: [],
        loops: [
          {
            iterations: [{ nodes: [{ id: "owner-step", status: "running" }] }],
          },
        ],
      }),
    );
    await expect(doubles.access.receive(owned, lease)).resolves.toBeDefined();
  });
});

describe("RunnerManagedAccess draining and rights", () => {
  const lease = request({ kind: "lease" });

  it("lets a draining job finish after the step ended", async () => {
    const doubles = setup();
    doubles.findRun.mockResolvedValue(
      runOf({
        status: "completed",
        steps: [],
        runnerJobs: [{ jobId: "job-1", closeout: "pending" }],
      }),
    );

    await expect(doubles.access.receive(jobOf(), lease)).resolves.toBeDefined();
  });

  it("does not drain jobs of other entries or confirmed closeout", async () => {
    const doubles = setup();
    for (const runnerJobs of [
      [{ jobId: "other", closeout: "pending" }],
      [{ jobId: "job-1", closeout: "confirmed" }],
      undefined,
    ]) {
      doubles.findRun.mockResolvedValueOnce(
        runOf({ status: "completed", runnerJobs }),
      );
      await expect(
        doubles.access.receive(jobOf(), lease),
      ).rejects.toMatchObject(denied("plan_access_denied"));
    }
  });

  it("requires the right to run the plan", async () => {
    const doubles = setup();
    doubles.requirePlan.mockResolvedValue({
      canEdit: true,
      rights: { canRun: false },
    });

    await expect(doubles.access.receive(jobOf(), lease)).rejects.toMatchObject(
      denied("plan_access_denied"),
    );
    expect(doubles.requirePlan).toHaveBeenCalledWith("owner", "plan-1");
  });

  it("rechecks the person of a remote connection", async () => {
    const doubles = setup();

    await doubles.access.receive(
      jobWith(undefined, { connectionId: "c1" }),
      lease,
    );

    expect(doubles.requireUser).toHaveBeenCalledWith("owner", "c1");
  });
});

describe("RunnerManagedAccess routing", () => {
  it("delegates files to the file service", async () => {
    const doubles = setup();

    for (const kind of ["prepare", "asset"])
      await expect(
        doubles.access.receive(jobOf(), request({ kind })),
      ).resolves.toBe("files");
    expect(doubles.filesReceive).toHaveBeenCalledTimes(2);
  });

  it("rejects bridge requests without a sealed bridge", async () => {
    const doubles = setup();

    await expect(
      doubles.access.receive(
        jobWith({ kind: "script" }),
        request({ kind: "list" }),
      ),
    ).rejects.toMatchObject(denied("plan_mcp_unavailable"));
  });

  it("rejects a bridge request whose job changed after the owner check", async () => {
    const doubles = setup();
    const original = jobOf();

    for (const changed of ["plan", "execution"]) {
      let reads = 0;
      const changing = {
        jobId: "job-1",
        get plan() {
          return changed === "plan" && reads > 0 ? undefined : original.plan;
        },
        get execution() {
          reads += 1;
          return changed === "execution" && reads > 1
            ? { managed: undefined }
            : original.execution;
        },
      } as unknown as RunnerJob;

      await expect(
        doubles.access.receive(changing, request({ kind: "list" })),
      ).rejects.toMatchObject(denied("plan_context_changed"));
    }
  });

  it("rejects an unknown request kind", async () => {
    const doubles = setup();

    await expect(
      doubles.access.receive(jobOf(), request({ kind: "other" })),
    ).rejects.toMatchObject(denied("plan_mcp_unavailable"));
  });

  it("rejects a bridge that no longer resolves", async () => {
    const doubles = setup();
    doubles.resolveBridge.mockResolvedValue(null);

    await expect(
      doubles.access.receive(jobOf(), request({ kind: "list" })),
    ).rejects.toMatchObject(denied("plan_mcp_unavailable"));
    expect(doubles.decrypt).toHaveBeenCalledWith(
      "runner-turn:attempt",
      "sealed",
    );
  });

  it("hands binary transfers to the binary handler", async () => {
    const doubles = setup();

    for (const kind of ["upload", "download"])
      await expect(
        doubles.access.receive(jobOf(), request({ kind })),
      ).resolves.toBe("binary");
    expect(doubles.binary).toHaveBeenCalledTimes(2);
  });
});

describe("RunnerManagedAccess bridge", () => {
  const upload = TOOL_ENTRIES.find(
    (entry) => entry.operation === "assets.upload.prepare",
  );
  const other = TOOL_ENTRIES.find(
    (entry) => entry.operation !== "assets.upload.prepare",
  );

  it("lists the tools the identity may use", async () => {
    const doubles = setup();
    doubles.handle.mockResolvedValue({ tools: ["assets.upload.prepare"] });

    const reply = await doubles.access.receive(
      jobOf(),
      request({ kind: "list" }),
    );

    expect(reply).toEqual({
      tools: [expect.objectContaining({ name: upload?.tool.name })],
    });
    expect(doubles.handle).toHaveBeenCalledWith("token-1", {
      operation: "verify",
    });
  });

  it("rejects an identity without tools", async () => {
    const doubles = setup();

    await expect(
      doubles.access.receive(jobOf(), request({ kind: "list" })),
    ).rejects.toMatchObject(denied("plan_mcp_unavailable"));
  });

  it("rejects an unknown tool", async () => {
    const doubles = setup();

    await expect(
      doubles.access.receive(jobOf(), request({ kind: "call", name: "nope" })),
    ).rejects.toMatchObject(denied("plan_mcp_unavailable"));
  });

  it("calls a tool without recording an upload ticket", async () => {
    const doubles = setup();

    const reply = await doubles.access.receive(
      jobOf(),
      request({ kind: "call", name: other?.tool.name, arguments: { a: 1 } }),
    );

    expect(reply).toEqual({ ok: true });
    expect(doubles.handle).toHaveBeenCalledWith("token-1", {
      operation: other?.operation,
      parameters: { a: 1 },
    });
    expect(doubles.uploadTicket).not.toHaveBeenCalled();
  });

  it("records upload tickets for the recording attempt", async () => {
    const doubles = setup();
    const call = request({
      kind: "call",
      name: upload?.tool.name,
      arguments: { fileName: "a" },
    });

    await doubles.access.receive(jobOf(), call);
    await doubles.access.receive(
      jobOf({
        plan: {
          managed: true,
          runId: "run-1",
          stepId: "step",
          attemptId: "attempt",
          recordingAttemptId: "recording",
        },
      }),
      call,
    );

    expect(doubles.uploadTicket.mock.calls.map((entry) => entry[0])).toEqual([
      "attempt",
      "recording",
    ]);
  });

  it("reports operation errors as tool errors and rethrows others", async () => {
    const doubles = setup();
    const call = request({ kind: "call", name: other?.tool.name });
    doubles.handle.mockRejectedValueOnce(new AgentOperationError("NOT_FOUND"));
    doubles.handle.mockRejectedValueOnce(new TypeError("boom"));

    await expect(doubles.access.receive(jobOf(), call)).resolves.toEqual({
      isError: true,
      code: "NOT_FOUND",
      details: undefined,
    });
    await expect(doubles.access.receive(jobOf(), call)).rejects.toThrow("boom");
  });
});

describe("RunnerManagedAccess provider body", () => {
  const api = { kind: "api", bodyFile: "body-ref" };

  it("serves a chunk of the prompt or request body", async () => {
    const doubles = setup();
    doubles.readBody.mockResolvedValue("abcdef");
    const prompt = jobWith(api, { promptFile: "prompt-ref" });

    const first = await doubles.access.receive(
      prompt,
      request({ kind: "provider-body", offset: 2, source: "prompt" }),
    );
    const second = await doubles.access.receive(
      prompt,
      request({ kind: "provider-body", offset: 0 }),
    );

    expect(first).toEqual({
      base64: Buffer.from("cdef").toString("base64"),
      size: 6,
      done: true,
    });
    expect(second).toMatchObject({ done: true });
    expect(doubles.readBody.mock.calls).toEqual([["prompt-ref"], ["body-ref"]]);
  });

  it("requires a body reference of an API program", async () => {
    const doubles = setup();

    await expect(
      doubles.access.receive(
        jobWith({ kind: "script" }),
        request({ kind: "provider-body", offset: 0 }),
      ),
    ).rejects.toMatchObject(denied("plan_context_changed"));
    await expect(
      doubles.access.receive(
        jobWith(api),
        request({ kind: "provider-body", offset: 0, source: "prompt" }),
      ),
    ).rejects.toMatchObject(denied("plan_context_changed"));
  });

  it("rejects oversized bodies and offsets beyond the body", async () => {
    const doubles = setup();
    doubles.readBody.mockResolvedValue("a".repeat(33_554_433));
    await expect(
      doubles.access.receive(
        jobWith(api),
        request({ kind: "provider-body", offset: 0 }),
      ),
    ).rejects.toMatchObject(denied("plan_context_changed"));

    doubles.readBody.mockResolvedValue("abc");
    await expect(
      doubles.access.receive(
        jobWith(api),
        request({ kind: "provider-body", offset: 4 }),
      ),
    ).rejects.toMatchObject(denied("plan_context_changed"));
  });

  it("marks a partial chunk as not done", async () => {
    const doubles = setup();
    doubles.readBody.mockResolvedValue("a".repeat(600_000));

    const reply = await doubles.access.receive(
      jobWith(api),
      request({ kind: "provider-body", offset: 0 }),
    );

    expect(reply).toMatchObject({ size: 600_000, done: false });
  });
});
