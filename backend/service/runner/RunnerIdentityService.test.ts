import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SerialQueue } from "@/backend/concurrency/SerialQueue";

import {
  LOCAL_RUNNER_CONNECTION_ID,
  provisionLocalRunner,
} from "./LocalRunnerIdentity";
import { RunnerIdentityService } from "./RunnerIdentityService";
import { digest, GRANT_MILLISECONDS } from "./RunnerServiceSupport";

import type { RunnerRecord } from "@/backend/database/repositories/runner/RunnerRepository";

vi.mock("./LocalRunnerIdentity", () => ({
  LOCAL_RUNNER_CONNECTION_ID: "00000000-0000-4000-8000-000000000001",
  provisionLocalRunner: vi.fn(),
}));

type ServiceContext = ConstructorParameters<typeof RunnerIdentityService>[0];

interface Doubles {
  readonly service: RunnerIdentityService;
  readonly find: ReturnType<typeof vi.fn>;
  readonly create: ReturnType<typeof vi.fn>;
  readonly requireSetup: ReturnType<typeof vi.fn>;
  readonly requireRevision: ReturnType<typeof vi.fn>;
  readonly requireUsable: ReturnType<typeof vi.fn>;
}

function setup(revision = 3): Doubles {
  const find = vi.fn().mockResolvedValue(null);
  const create = vi.fn().mockResolvedValue(undefined);
  const requireSetup = vi.fn().mockResolvedValue(undefined);
  const requireRevision = vi.fn().mockResolvedValue(undefined);
  const requireUsable = vi.fn().mockResolvedValue({ revision });
  const context = {
    repository: { find, create },
    connections: { requireUsable },
    writes: new SerialQueue(),
    requireSetup,
    requireRevision,
  } as unknown as ServiceContext;
  return {
    service: new RunnerIdentityService(context),
    find,
    create,
    requireSetup,
    requireRevision,
    requireUsable,
  };
}

function storedRecord(token: string): RunnerRecord {
  return {
    connectionId: "c1",
    runnerId: "runner-1",
    tokenHash: digest(token),
    connectionRevision: 3,
    state: { sessionId: "session-1" },
  } as unknown as RunnerRecord;
}

beforeEach(() => {
  vi.mocked(provisionLocalRunner).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RunnerIdentityService", () => {
  it("issues a grant that registers a runner exactly once", async () => {
    const doubles = setup();
    const { grant, expiresAt } = await doubles.service.authorize("u1", "c1");

    const registered = await doubles.service.authenticate("c1", grant);

    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
    expect(registered.token).toEqual(expect.any(String));
    expect(registered.runnerId).toEqual(expect.any(String));
    expect(doubles.create).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "c1",
        connectionRevision: 3,
        tokenHash: digest(registered.token ?? ""),
      }),
    );
    await expect(doubles.service.authenticate("c1", grant)).rejects.toThrow(
      "Invalid runner grant",
    );
  });

  it("drops expired grants of other connections on authorize", async () => {
    vi.useFakeTimers();
    const doubles = setup();
    const old = await doubles.service.authorize("u1", "c-old");
    vi.advanceTimersByTime(GRANT_MILLISECONDS + 1);
    await doubles.service.authorize("u1", "c-new");

    await expect(
      doubles.service.authenticate("c-old", old.grant),
    ).rejects.toThrow("Invalid runner grant");
  });

  it("keeps unexpired grants of other connections on authorize", async () => {
    const doubles = setup();
    const first = await doubles.service.authorize("u1", "c-a");
    await doubles.service.authorize("u1", "c-b");

    await expect(
      doubles.service.authenticate("c-a", first.grant),
    ).resolves.toMatchObject({ connectionId: "c-a" });
  });

  it("rejects an expired grant", async () => {
    vi.useFakeTimers();
    const doubles = setup();
    const { grant } = await doubles.service.authorize("u1", "c1");
    vi.advanceTimersByTime(GRANT_MILLISECONDS);

    await expect(doubles.service.authenticate("c1", grant)).rejects.toThrow(
      "Invalid runner grant",
    );
  });

  it("rejects a wrong grant credential and a missing grant", async () => {
    const doubles = setup();
    await doubles.service.authorize("u1", "c1");

    await expect(doubles.service.authenticate("c1", "wrong")).rejects.toThrow(
      "Invalid runner grant",
    );
    await expect(doubles.service.authenticate("c2", "wrong")).rejects.toThrow(
      "Invalid runner grant",
    );
  });
});

describe("RunnerIdentityService authentication", () => {
  it("rejects a grant after the connection revision changed", async () => {
    const doubles = setup();
    const { grant } = await doubles.service.authorize("u1", "c1");
    doubles.requireUsable.mockResolvedValue({ revision: 4 });

    await expect(doubles.service.authenticate("c1", grant)).rejects.toThrow(
      "Runner configuration changed",
    );
  });

  it("forgets a grant explicitly", async () => {
    const doubles = setup();
    const { grant } = await doubles.service.authorize("u1", "c1");

    doubles.service.forget("c1");

    await expect(doubles.service.authenticate("c1", grant)).rejects.toThrow(
      "Invalid runner grant",
    );
  });

  it("rejects an oversized credential", async () => {
    const doubles = setup();

    await expect(
      doubles.service.authenticate("c1", "x".repeat(201)),
    ).rejects.toThrow("Invalid runner credential");
  });

  it("authenticates a stored token without disclosing a new one", async () => {
    const doubles = setup();
    doubles.find.mockResolvedValue(storedRecord("secret"));

    await expect(doubles.service.authenticate("c1", "secret")).resolves.toEqual(
      {
        connectionId: "c1",
        runnerId: "runner-1",
        token: null,
        sessionId: "session-1",
      },
    );
    expect(doubles.requireRevision).toHaveBeenCalled();
  });

  it("rejects a wrong stored token", async () => {
    const doubles = setup();
    doubles.find.mockResolvedValue(storedRecord("secret"));

    await expect(doubles.service.authenticate("c1", "other")).rejects.toThrow(
      "Invalid runner credential",
    );
  });

  it("authenticates the local runner through its provisioned record", async () => {
    const doubles = setup();
    vi.mocked(provisionLocalRunner).mockResolvedValue({
      ...storedRecord("local"),
      connectionId: LOCAL_RUNNER_CONNECTION_ID,
    });

    await expect(
      doubles.service.authenticate(LOCAL_RUNNER_CONNECTION_ID, "local"),
    ).resolves.toMatchObject({ runnerId: "runner-1", token: null });
  });

  it("rejects the local runner while it is not provisioned", async () => {
    const doubles = setup();
    vi.mocked(provisionLocalRunner).mockResolvedValue(null);

    await expect(
      doubles.service.authenticate(LOCAL_RUNNER_CONNECTION_ID, "local"),
    ).rejects.toThrow("Local runner is not provisioned");
  });
});
