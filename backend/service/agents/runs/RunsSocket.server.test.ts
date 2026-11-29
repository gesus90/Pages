import { request } from "node:http";
import { chmod, lstat, mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";
import { AgentPlanCancelledError } from "@/backend/error/AgentPlanCancelledError";
import { AgentPlanPausedError } from "@/backend/error/AgentPlanPausedError";
import { logCaughtError } from "@/backend/logging/Logger";

import { RunsSocket } from "./RunsSocket";
import { RunsSocketSandbox } from "./RunsSocketTestFixture";

import type { Server } from "node:http";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
vi.mock("@/definition/PagesRunsRunner", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  PAGES_RUNNER_TIMEOUT_MS: 300,
  PAGES_RUNNER_MAX_BYTES: 2000,
}));

const sandbox = new RunsSocketSandbox();

interface RawReply {
  readonly status: number;
  readonly body: string;
}

function send(
  socketPath: string,
  options: { method?: string; path: string; body?: string },
): Promise<RawReply> {
  return new Promise((resolve, reject) => {
    const call = request(
      { socketPath, method: options.method ?? "POST", path: options.path },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body }),
        );
      },
    );
    call.on("error", reject);
    call.end(options.body);
  });
}

const WAKE = JSON.stringify({ version: 1, operation: "wake" });

describe("RunsSocket requests", () => {
  afterEach(() => sandbox.dispose());

  it("answers a wake request and wakes the engine", async () => {
    const wake = vi.fn();
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, wake);

    const reply = await send(socketPath, { path: "/v1/wake", body: WAKE });

    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({ version: 1, accepted: true });
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it("refuses a wake request with an invalid body and malformed JSON", async () => {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn());

    const invalid = await send(socketPath, { path: "/v1/wake", body: "{}" });
    const malformed = await send(socketPath, { path: "/v1/wake", body: "{" });

    expect(invalid.status).toBe(503);
    expect(JSON.parse(invalid.body)).toMatchObject({
      ok: false,
      error: "unavailable",
    });
    expect(malformed.status).toBe(503);
  });

  it("answers 404 for other methods, paths and a control path without handler", async () => {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn());

    const get = await send(socketPath, { method: "GET", path: "/v1/wake" });
    const other = await send(socketPath, { path: "/other", body: "{}" });
    const control = await send(socketPath, { path: "/v1/runner", body: "{}" });

    expect([get.status, other.status, control.status]).toEqual([404, 404, 404]);
  });

  it("answers 404 for the endpoint the socket does not serve", async () => {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn(), () => Promise.resolve(1));

    const engine = await send(socketPath, { path: "/v1/engine", body: "{}" });

    expect(engine.status).toBe(404);
  });

  it("refuses a body above the limit", async () => {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn(), () => Promise.resolve(1));

    const reply = await send(socketPath, {
      path: "/v1/runner",
      body: JSON.stringify("x".repeat(3000)),
    }).catch(() => ({ status: 413, body: "" }));

    expect(reply.status).toBe(413);
  });
});

describe("RunsSocket control handler", () => {
  afterEach(() => sandbox.dispose());

  it("returns the result of the control handler", async () => {
    const handle = vi.fn((input: unknown) => Promise.resolve(input));
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn(), handle, "/v1/engine");

    const reply = await send(socketPath, {
      path: "/v1/engine",
      body: '{"a":1}',
    });

    expect(JSON.parse(reply.body)).toEqual({
      version: 1,
      ok: true,
      result: { a: 1 },
    });
  });

  it("still wakes through a socket with a control handler", async () => {
    const wake = vi.fn();
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, wake, () => Promise.resolve(1));

    const reply = await send(socketPath, { path: "/v1/wake", body: WAKE });

    expect(reply.status).toBe(200);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it("names the failure of the control handler", async () => {
    const failures: Record<string, Error> = {
      paused: new AgentPlanPausedError(),
      cancelled: new AgentPlanCancelledError(),
      agent: new AgentError("plan_mcp_unavailable"),
      other: new Error("boom"),
    };
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn(), (input) =>
      Promise.reject(failures[(input as { kind: string }).kind]),
    );

    const errors: string[] = [];
    for (const kind of Object.keys(failures)) {
      const reply = await send(socketPath, {
        path: "/v1/runner",
        body: JSON.stringify({ kind }),
      });
      errors.push((JSON.parse(reply.body) as { error: string }).error);
    }

    expect(errors).toEqual([
      "dispatch_paused",
      "dispatch_cancelled",
      "plan_mcp_unavailable",
      "unavailable",
    ]);
  });

  it("destroys the connection when the reply cannot be written", async () => {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn(), () => Promise.resolve(1n));

    await expect(
      send(socketPath, { path: "/v1/runner", body: "{}" }),
    ).rejects.toThrow();
    expect(logCaughtError).toHaveBeenCalledWith(
      "RunsSocket",
      expect.any(Error),
    );
  });

  it("destroys a request whose body does not arrive in time", async () => {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn(), () => Promise.resolve(1));

    await new Promise<void>((resolve) => {
      const call = request({ socketPath, method: "POST", path: "/v1/runner" });
      call.on("error", () => resolve());
      call.write("{");
    });
  });
});

describe("RunsSocket.listen", () => {
  afterEach(() => sandbox.dispose());

  it("binds a private socket and replaces a stale one", async () => {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn());

    await sandbox.serve(socketPath, vi.fn());

    expect((await lstat(socketPath)).mode & 0o777).toBe(0o600);
    expect((await lstat(path.dirname(socketPath))).mode & 0o777).toBe(0o700);
  });

  it("reports server errors through the log", async () => {
    const socketPath = await sandbox.socketPath();
    const socket = await sandbox.serve(socketPath, vi.fn());
    const failure = new Error("server");

    (socket as unknown as { server: Server }).server.emit("error", failure);

    expect(logCaughtError).toHaveBeenCalledWith("RunsSocket", failure);
  });

  it("refuses a directory that is a link", async () => {
    const socketPath = await sandbox.socketPath();
    const real = path.join(path.dirname(path.dirname(socketPath)), "real");
    await mkdir(real);
    await symlink(real, path.dirname(socketPath));

    await expect(new RunsSocket(socketPath, vi.fn()).listen()).rejects.toThrow(
      "Unsafe run socket directory",
    );
  });

  it("refuses a directory of another user", async () => {
    const socketPath = await sandbox.socketPath();
    const real = process.getuid?.() ?? 0;
    vi.spyOn(process, "getuid").mockReturnValue(real + 1);

    await expect(new RunsSocket(socketPath, vi.fn()).listen()).rejects.toThrow(
      "Unsafe run socket directory",
    );
    vi.restoreAllMocks();
  });

  it("refuses a socket path that is not a socket", async () => {
    const socketPath = await sandbox.socketPath();
    await mkdir(path.dirname(socketPath), { recursive: true });
    await writeFile(socketPath, "x");

    await expect(new RunsSocket(socketPath, vi.fn()).listen()).rejects.toThrow(
      "Unsafe run socket path",
    );
  });

  it("refuses a socket of another user", async () => {
    const socketPath = await sandbox.socketPath();
    await sandbox.serve(socketPath, vi.fn());
    const real = process.getuid?.() ?? 0;
    vi.spyOn(process, "getuid")
      .mockReturnValueOnce(real)
      .mockReturnValue(real + 1);

    await expect(new RunsSocket(socketPath, vi.fn()).listen()).rejects.toThrow(
      "Unsafe run socket path",
    );
    vi.restoreAllMocks();
  });

  it("reports a failure to bind", async () => {
    const socketPath = await sandbox.socketPath();
    const tooLong = `${socketPath}${"x".repeat(200)}`;
    await mkdir(path.dirname(socketPath), { recursive: true });
    await chmod(path.dirname(socketPath), 0o700);

    await expect(new RunsSocket(tooLong, vi.fn()).listen()).rejects.toThrow();
  });
});
