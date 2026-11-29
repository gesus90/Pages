import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RunnerGitHubAccessService } from "./RunnerGitHubAccessService";

import type { Mock } from "vitest";
import type { RunnerGitHubAccessCommand } from "@/definition/RunnerGitHubAccess";
import type { RunnerService } from "./RunnerService";

const CONNECTION = "conn";
const REPOSITORY = "owner/repo";
const STALE_REQUEST_ID = "5d0c1c7e-6f0e-4a45-9d1b-0c7f2a1b3c4d";
const REQUEST_TIMEOUT_MILLISECONDS = 75_000;

function setup(options: { supports?: boolean } = {}): {
  readonly service: RunnerGitHubAccessService;
  readonly runners: { readonly requireOnline: Mock<() => Promise<void>> };
  readonly send: Mock<(command: RunnerGitHubAccessCommand) => void>;
} {
  const runners = {
    requireOnline: vi.fn(() => Promise.resolve()),
    supportsGitHubAccess: vi.fn(() => options.supports ?? true),
  };
  const service = new RunnerGitHubAccessService(
    runners as unknown as RunnerService,
  );
  const send = vi.fn<(command: RunnerGitHubAccessCommand) => void>();
  return { service, runners, send };
}

function reply(
  requestId: string | undefined,
  repository = REPOSITORY,
): Record<string, unknown> {
  return {
    version: 1,
    type: "github-access-result",
    requestId,
    repository,
    read: { allowed: true, reason: "verified" },
    write: { allowed: false, reason: "denied" },
  };
}

/** Starts a probe and lets it reach the channel; the outcome is captured, never thrown. */
async function startProbe(
  service: RunnerGitHubAccessService,
): Promise<{ readonly outcome: Promise<unknown> }> {
  const outcome = service
    .execute("u1", CONNECTION, REPOSITORY)
    .catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(0);
  return { outcome };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RunnerGitHubAccessService.execute", () => {
  it("sends the probe and resolves with the matching reply", async () => {
    const { service, runners, send } = setup();
    service.attach(CONNECTION, send);

    const { outcome } = await startProbe(service);
    const command = send.mock.calls[0]?.[0];
    service.receive(CONNECTION, reply(command?.requestId));

    expect(runners.requireOnline).toHaveBeenCalledWith("u1", CONNECTION);
    expect(command).toMatchObject({
      type: "github-access",
      repository: REPOSITORY,
    });
    await expect(outcome).resolves.toMatchObject({ repository: REPOSITORY });
  });

  it("rejects an invalid repository name before any I/O", async () => {
    const { service, runners } = setup();

    await expect(
      service.execute("u1", CONNECTION, "--upload-pack=x"),
    ).rejects.toThrow();
    expect(runners.requireOnline).not.toHaveBeenCalled();
  });

  it.each([
    ["no channel", false, true],
    ["no capability", true, false],
  ])("is unavailable with %s", async (label, attached, supports) => {
    const { service, send } = setup({ supports });
    if (attached) service.attach(CONNECTION, send);

    await expect(service.execute("u1", CONNECTION, REPOSITORY)).rejects.toThrow(
      "Runner GitHub channel unavailable",
    );
  });

  it("allows one pending probe per channel and times out", async () => {
    const { service, send } = setup();
    service.attach(CONNECTION, send);
    const { outcome } = await startProbe(service);

    await expect(service.execute("u1", CONNECTION, REPOSITORY)).rejects.toThrow(
      "Runner GitHub channel unavailable",
    );

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MILLISECONDS);
    expect(await outcome).toEqual(new Error("Runner GitHub request timed out"));
  });
});

describe("RunnerGitHubAccessService.receive", () => {
  it("ignores replies for unknown channels and stale requests", () => {
    const { service, send } = setup();

    service.receive(CONNECTION, reply(STALE_REQUEST_ID));
    service.attach(CONNECTION, send);
    service.receive(CONNECTION, reply(STALE_REQUEST_ID));

    expect(send).not.toHaveBeenCalled();
  });

  it("rejects malformed replies", () => {
    const { service } = setup();

    expect(() => service.receive(CONNECTION, { type: "x" })).toThrow();
  });

  it("rejects a reply for another repository", async () => {
    const { service, send } = setup();
    service.attach(CONNECTION, send);
    const { outcome } = await startProbe(service);

    expect(() =>
      service.receive(
        CONNECTION,
        reply(send.mock.calls[0]?.[0].requestId, "other/repo"),
      ),
    ).toThrow("Runner repository mismatch");

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MILLISECONDS);
    await outcome;
  });
});

describe("RunnerGitHubAccessService.attach", () => {
  it("rejects a pending probe when the channel is replaced", async () => {
    const { service, send } = setup();
    service.attach(CONNECTION, send);
    const { outcome } = await startProbe(service);

    service.attach(CONNECTION, send);

    expect(await outcome).toEqual(new Error("Runner channel replaced"));
  });

  it("rejects a pending probe on close", async () => {
    const { service, send } = setup();
    const detach = service.attach(CONNECTION, send);
    const { outcome } = await startProbe(service);

    detach();

    expect(await outcome).toEqual(new Error("Runner channel closed"));
  });

  it("keeps a newer channel when a replaced one closes", async () => {
    const { service, send } = setup();
    const replacement = vi.fn();
    const detachOld = service.attach(CONNECTION, send);
    service.attach(CONNECTION, replacement);

    detachOld();
    const { outcome } = await startProbe(service);

    expect(replacement).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MILLISECONDS);
    await outcome;
  });
});
