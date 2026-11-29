import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentExecutionError } from "@/backend/error/AgentExecutionErrors";
import { readTextProviderResponse } from "@/backend/agents/providers/TextProviderPayload";

import { RunnerManagedAccess } from "./RunnerManagedAccess";

import type * as TextProviderPayload from "@/backend/agents/providers/TextProviderPayload";
import type { RunnerJob } from "@/definition/RunnerProtocol";
import type { RunnerPagesRequest } from "@/definition/RunnerPagesAccess";

vi.mock("@/backend/agents/providers/TextProviderPayload", async () => {
  const actual = await vi.importActual<typeof TextProviderPayload>(
    "@/backend/agents/providers/TextProviderPayload",
  );
  return { ...actual, readTextProviderResponse: vi.fn() };
});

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

beforeEach(() => {
  vi.mocked(readTextProviderResponse).mockReset();
});

const openCode = {
  kind: "cli",
  access: "yolo",
  model: "google/gemini",
  route: { tool: "opencode" },
};
const contextRequest = request({ kind: "turn-context" });

function credentials(secrets?: readonly string[]): unknown {
  return {
    secrets,
    environmentFor: (provider: string) => ({
      OPENCODE_AUTH_CONTENT: `auth-${provider}`,
    }),
  };
}

describe("RunnerManagedAccess provider context", () => {
  it("gives a full environment no helper context", async () => {
    const doubles = setup();

    await expect(
      doubles.access.receive(
        jobWith({ kind: "cli", access: "full_environment" }),
        contextRequest,
      ),
    ).resolves.toEqual({});
  });

  it("delegates other programs to the Git helper context", async () => {
    const doubles = setup();
    const programs = [
      undefined,
      { kind: "script" },
      { kind: "cli", access: "yolo", route: { tool: "codex" } },
      openCode,
    ];

    for (const program of programs)
      await expect(
        doubles.access.receive(jobWith(program), contextRequest),
      ).resolves.toEqual({ secrets: ["gh"] });
  });

  it("builds the endpoint and headers of an API turn", async () => {
    const doubles = setup();
    const job = jobWith({
      kind: "api",
      provider: "openai",
      connectionId: "conn",
      path: "/chat",
    });

    const reply = (await doubles.access.receive(job, contextRequest)) as {
      url: string;
      headers: Record<string, string>;
    };

    expect(reply.url.endsWith("/chat")).toBe(true);
    expect(reply.headers.Authorization).toBe("Bearer key-1");
    expect(doubles.decrypt).toHaveBeenCalledWith("conn", "sealed-key");
  });

  it("rejects a missing or changed connection and a missing key", async () => {
    const doubles = setup();
    const job = jobWith({
      kind: "api",
      provider: "openai",
      connectionId: "conn",
      path: "/chat",
    });

    doubles.findConnection.mockResolvedValueOnce(null);
    await expect(
      doubles.access.receive(job, contextRequest),
    ).rejects.toMatchObject(denied("plan_context_changed"));
    doubles.findConnection.mockResolvedValueOnce({ provider: "anthropic" });
    await expect(
      doubles.access.receive(job, contextRequest),
    ).rejects.toMatchObject(denied("plan_context_changed"));
    doubles.findSecret.mockResolvedValueOnce(null);
    await expect(
      doubles.access.receive(job, contextRequest),
    ).rejects.toMatchObject(denied("secret_unavailable"));
  });
});

describe("RunnerManagedAccess OpenCode context", () => {
  const job = jobWith(openCode, { connectionId: "conn" });
  const linked = jobWith(
    { ...openCode, linkedProvider: "openrouter" },
    { connectionId: "conn" },
  );

  it("merges native credentials with the Git helper context", async () => {
    const doubles = setup();
    doubles.nativeCredentials.mockResolvedValue(credentials(["native"]));

    await expect(doubles.access.receive(job, contextRequest)).resolves.toEqual({
      secrets: ["gh", "native"],
      auth: "auth-google",
    });
    expect(doubles.nativeCredentials).toHaveBeenCalledWith("conn");
  });

  it("tolerates helpers and credentials without secrets", async () => {
    const doubles = setup();
    doubles.githubContext.mockResolvedValue({});
    doubles.nativeCredentials.mockResolvedValue(credentials());

    await expect(doubles.access.receive(job, contextRequest)).resolves.toEqual({
      secrets: [],
      auth: "auth-google",
    });
  });

  it("authenticates a linked provider with the stored key", async () => {
    const doubles = setup();
    doubles.findConnection.mockResolvedValue({ provider: "openrouter" });

    const reply = (await doubles.access.receive(linked, contextRequest)) as {
      auth: string;
    };

    expect(JSON.parse(reply.auth)).toEqual({
      openrouter: { type: "api", key: "key-1" },
    });
  });

  it("rejects a linked connection of another provider", async () => {
    const doubles = setup();
    doubles.findConnection.mockResolvedValue(null);
    await expect(
      doubles.access.receive(linked, contextRequest),
    ).rejects.toMatchObject(denied("plan_context_changed"));

    doubles.findConnection.mockResolvedValue({ provider: "openai" });
    await expect(
      doubles.access.receive(linked, contextRequest),
    ).rejects.toMatchObject(denied("plan_context_changed"));
  });

  it("rejects a command that changed while the context was built", async () => {
    const doubles = setup();
    const programs = [{ kind: "api" }, openCode];
    const connections = ["conn", undefined];

    for (const [index, program] of programs.entries()) {
      let reads = 0;
      const execution = {
        get program() {
          reads += 1;
          return reads === 1 ? openCode : program;
        },
        get managed() {
          return { connectionId: reads > 1 ? connections[index] : "conn" };
        },
      };
      const changing = jobOf({ execution });

      await expect(
        doubles.access.receive(changing, contextRequest),
      ).rejects.toMatchObject(denied("plan_context_changed"));
    }
  });
});

describe("RunnerManagedAccess provider response", () => {
  const api = {
    kind: "api",
    provider: "openai",
    connectionId: "conn",
    webSearch: true,
  };
  const job = jobWith(api);

  function response(overrides: Record<string, unknown> = {}): Request {
    return request({
      kind: "provider-response",
      status: 200,
      headers: {},
      payload: {},
      ...overrides,
    });
  }

  it("requires an API program", async () => {
    const doubles = setup();

    await expect(
      doubles.access.receive(jobWith({ kind: "script" }), response()),
    ).rejects.toMatchObject(denied("plan_context_changed"));
  });

  it("classifies provider failures with a reset time for retryable ones", async () => {
    const doubles = setup();

    const limited = await doubles.access.receive(
      job,
      response({ status: 429, headers: { "retry-after": "60" } }),
    );
    const rejected = await doubles.access.receive(
      job,
      response({ status: 401 }),
    );

    expect(limited).toMatchObject({ failureCode: "provider_rate_limited" });
    expect((limited as { resetAt: unknown }).resetAt).toEqual(
      expect.any(String),
    );
    expect(rejected).toEqual({
      failureCode: "provider_auth_failed",
      resetAt: null,
    });
  });

  it("returns the redacted answer text", async () => {
    const doubles = setup();
    vi.mocked(readTextProviderResponse).mockReturnValue("hello key-1 key-1");

    await expect(doubles.access.receive(job, response())).resolves.toEqual({
      output: "hello [redacted] [redacted]",
    });
    expect(readTextProviderResponse).toHaveBeenCalledWith(
      "openai",
      {},
      {
        webSearch: true,
      },
    );
  });

  it("maps unreadable answers to a bad response", async () => {
    const doubles = setup();
    vi.mocked(readTextProviderResponse).mockImplementation(() => {
      throw new AgentExecutionError("invalidOutput");
    });

    await expect(doubles.access.receive(job, response())).resolves.toEqual({
      failureCode: "provider_bad_response",
    });
  });

  it("rethrows unexpected failures and requires the key", async () => {
    const doubles = setup();
    vi.mocked(readTextProviderResponse).mockImplementation(() => {
      throw new TypeError("boom");
    });
    await expect(doubles.access.receive(job, response())).rejects.toThrow(
      "boom",
    );

    doubles.findSecret.mockResolvedValue(null);
    await expect(doubles.access.receive(job, response())).rejects.toMatchObject(
      denied("secret_unavailable"),
    );
  });
});
