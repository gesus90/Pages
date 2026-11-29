import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RUNNER_RELEASE } from "@/definition/RunnerMaintenance";

import { LOCAL_RUNNER_CONNECTION_ID } from "./LocalRunnerIdentity";
import { RunnerMaintenanceService } from "./RunnerMaintenanceService";

import type {
  RunnerMaintenanceState,
  RunnerSettings,
  RunnerUpdatePackage,
} from "@/definition/RunnerMaintenance";

const { runtimeAddress } = vi.hoisted(() => ({
  runtimeAddress: { publicUrl: undefined as string | undefined },
}));

vi.mock("./RunnerArtifact", () => ({
  runnerUpdatePackage: (): RunnerUpdatePackage => ({
    version: "default",
    sha256: "0",
    payload: "",
  }),
}));

vi.mock("@/backend/runtime/PagesRuntime", () => ({
  getPagesRuntime: async () => ({
    getConfig: () => ({ publicUrl: runtimeAddress.publicUrl }),
  }),
}));

type MaintenanceInput = ConstructorParameters<
  typeof RunnerMaintenanceService
>[0];
type Mock = ReturnType<typeof vi.fn<(...args: never[]) => unknown>>;

interface Doubles {
  readonly service: RunnerMaintenanceService;
  readonly settings: Mock;
  readonly save: Mock;
  readonly state: Mock;
  readonly record: Mock;
  readonly request: Mock;
  readonly overview: Mock;
  readonly status: Mock;
  readonly find: Mock;
}

const artifact: RunnerUpdatePackage = {
  version: RUNNER_RELEASE,
  sha256: "abc",
  payload: "code",
};
const sessionId = randomUUID();

function setup(
  settings: Partial<RunnerSettings> = {},
  withArtifact = true,
  publicAddress?: () => Promise<string | undefined>,
): Doubles {
  const settingsMock = vi.fn().mockResolvedValue({
    address: null,
    allowInsecureLan: false,
    automaticUpdates: false,
    ...settings,
  });
  const save = vi.fn().mockResolvedValue(undefined);
  const state = vi.fn().mockResolvedValue({ requested: false, receipt: null });
  const record = vi.fn().mockResolvedValue(undefined);
  const request = vi.fn().mockResolvedValue(undefined);
  const overview = vi.fn().mockResolvedValue([]);
  const status = vi.fn().mockResolvedValue({ isPaired: true });
  const find = vi.fn().mockResolvedValue({
    state: { sessionId, runnerVersion: "1.0.0" },
  });
  const input = {
    repository: { settings: settingsMock, save, state, record, request },
    runners: { overview, status },
    identities: { find },
    ...(withArtifact ? { artifact } : {}),
    ...(publicAddress ? { publicAddress } : {}),
  } as unknown as MaintenanceInput;
  return {
    service: new RunnerMaintenanceService(input),
    settings: settingsMock,
    save,
    state,
    record,
    request,
    overview,
    status,
    find,
  };
}

function receipt(overrides: Record<string, unknown> = {}): unknown {
  return {
    version: 1,
    type: "maintenance",
    sessionId,
    runnerVersion: "1.0.0",
    updateVersion: 1,
    status: "idle",
    ...overrides,
  };
}

describe("RunnerMaintenanceService settings", () => {
  beforeEach(() => {
    vi.stubEnv("PAGES_RUNNER_PUBLIC_URL", undefined);
    runtimeAddress.publicUrl = undefined;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prefers the stored address and secures its transport", async () => {
    const { service } = setup({ address: "http://stored.example" });

    await expect(
      service.settings("https://origin.example"),
    ).resolves.toMatchObject({ address: "wss://stored.example" });
  });

  it("falls back to the environment, runtime and origin in order", async () => {
    vi.stubEnv("PAGES_RUNNER_PUBLIC_URL", "https://env.example");
    expect((await setup().service.settings("https://o.example")).address).toBe(
      "wss://env.example",
    );

    vi.stubEnv("PAGES_RUNNER_PUBLIC_URL", undefined);
    runtimeAddress.publicUrl = "https://runtime.example";
    expect((await setup().service.settings("https://o.example")).address).toBe(
      "wss://runtime.example",
    );

    runtimeAddress.publicUrl = undefined;
    expect((await setup().service.settings("https://o.example")).address).toBe(
      "wss://o.example",
    );
  });

  it("allows insecure transport only by explicit consent", async () => {
    const { service } = setup({ allowInsecureLan: true });

    expect((await service.settings("https://o.example")).address).toBe(
      "ws://o.example",
    );
  });

  it("has no address without any source", async () => {
    await expect(setup().service.settings()).resolves.toMatchObject({
      address: null,
    });
  });

  it("uses an injected public address reader", async () => {
    const { service } = setup({}, true, async () => "https://injected.example");

    expect((await service.settings()).address).toBe("wss://injected.example");
  });

  it("falls back to the packaged update when none is injected", async () => {
    const doubles = setup({}, false);
    doubles.status.mockResolvedValue({ isPaired: true });
    doubles.state.mockResolvedValue({ requested: true, receipt: null });

    const reply = await doubles.service.receive("c1", receipt());

    expect(reply.update).toMatchObject({ version: "default" });
  });
});

describe("RunnerMaintenanceService persistence", () => {
  it("normalizes the address when saving", async () => {
    const doubles = setup();

    await doubles.service.save({
      address: "http://pages.example",
      allowInsecureLan: false,
      automaticUpdates: true,
    });

    expect(doubles.save).toHaveBeenCalledWith({
      address: "wss://pages.example",
      allowInsecureLan: false,
      automaticUpdates: true,
    });
  });

  it("saves an empty address as inherited", async () => {
    const doubles = setup();

    await doubles.service.save({
      address: null,
      allowInsecureLan: false,
      automaticUpdates: false,
    });

    expect(doubles.save).toHaveBeenCalledWith(
      expect.objectContaining({ address: null }),
    );
  });

  it("rejects invalid settings", async () => {
    await expect(setup().service.save({ address: 1 })).rejects.toThrow();
  });

  it("builds a pairing endpoint", async () => {
    const { service } = setup({ address: "https://pages.example" });

    await expect(service.pairing("c1", null, "host")).resolves.toEqual({
      endpoint: "wss://pages.example/runner/v1/channel/c1",
      allowInsecureLan: false,
    });
    await expect(service.pairing("c1", null)).resolves.toMatchObject({
      endpoint: "wss://pages.example/runner/v1/channel/c1",
    });
  });

  it("requires an address for pairing", async () => {
    vi.stubEnv("PAGES_RUNNER_PUBLIC_URL", undefined);
    runtimeAddress.publicUrl = undefined;

    await expect(setup().service.pairing("c1", null)).rejects.toThrow(
      "Runner Pages address required",
    );
  });

  it("persists a retry request for a registered runner only", async () => {
    const doubles = setup();
    doubles.overview.mockResolvedValue([
      { connectionId: "c1", runnerId: "r1" },
      { connectionId: "c2", runnerId: null },
    ]);

    await doubles.service.request("u1", "c1");
    await expect(doubles.service.request("u1", "c2")).rejects.toThrow(
      "Registered runner required",
    );
    await expect(doubles.service.request("u1", "c3")).rejects.toThrow(
      "Registered runner required",
    );

    expect(doubles.request).toHaveBeenCalledTimes(1);
  });

  it("only shows receipts of the current session in the overview", async () => {
    const doubles = setup();
    doubles.overview.mockResolvedValue([
      { connectionId: "c1" },
      { connectionId: "c2" },
    ]);
    const stored = { requested: true, receipt: { sessionId } };
    doubles.state.mockResolvedValue(stored);
    doubles.find.mockImplementation(async (id: string) =>
      id === "c1" ? { state: { sessionId } } : null,
    );

    const overview = await doubles.service.overview("u1");

    expect(overview["c1"]).toEqual(stored);
    expect(overview["c2"]).toEqual({ requested: true, receipt: null });
  });
});

describe("RunnerMaintenanceService receive", () => {
  beforeEach(() => {
    vi.stubEnv("PAGES_RUNNER_PUBLIC_URL", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects an invalid receipt", async () => {
    await expect(setup().service.receive("c1", {})).rejects.toThrow();
  });

  it("rejects an identity that is no longer authorized", async () => {
    const doubles = setup();
    doubles.status.mockResolvedValue({ isPaired: false });

    await expect(doubles.service.receive("c1", receipt())).rejects.toThrow(
      "Runner identity no longer authorized",
    );
  });

  it("rejects a missing record, other session or other version", async () => {
    const doubles = setup();
    const message = "Runner maintenance identity mismatch";

    doubles.find.mockResolvedValue(null);
    await expect(doubles.service.receive("c1", receipt())).rejects.toThrow(
      message,
    );
    doubles.find.mockResolvedValue({
      state: { sessionId: randomUUID(), runnerVersion: "1.0.0" },
    });
    await expect(doubles.service.receive("c1", receipt())).rejects.toThrow(
      message,
    );
    doubles.find.mockResolvedValue({
      state: { sessionId, runnerVersion: "0.9.0" },
    });
    await expect(doubles.service.receive("c1", receipt())).rejects.toThrow(
      message,
    );
  });

  it("records success for the verified release and offers nothing", async () => {
    const doubles = setup({
      automaticUpdates: true,
      address: "https://p.example",
    });
    doubles.find.mockResolvedValue({
      state: { sessionId, runnerVersion: RUNNER_RELEASE },
    });

    const reply = await doubles.service.receive(
      "c1",
      receipt({ runnerVersion: RUNNER_RELEASE }),
    );

    expect(doubles.record).toHaveBeenCalledWith("c1", expect.anything(), true);
    expect(reply).toEqual({
      version: 1,
      type: "maintenance",
      sessionId,
      endpoint: "wss://p.example/runner/v1/channel/c1",
      allowInsecureLan: false,
      update: undefined,
    });
  });

  it("settles failed and rolled-back receipts", async () => {
    const doubles = setup();

    await doubles.service.receive("c1", receipt({ status: "failed" }));
    await doubles.service.receive("c1", receipt({ status: "rolled-back" }));
    await doubles.service.receive("c1", receipt({ status: "restarting" }));

    expect(doubles.record.mock.calls.map((call) => call[2])).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("gives the local runner no endpoint", async () => {
    const doubles = setup({ address: "https://p.example" });

    const reply = await doubles.service.receive(
      LOCAL_RUNNER_CONNECTION_ID,
      receipt(),
    );

    expect(reply.endpoint).toBeNull();
  });

  it("gives a runner no endpoint without an address", async () => {
    const doubles = setup();
    runtimeAddress.publicUrl = undefined;

    expect(
      (await doubles.service.receive("c1", receipt())).endpoint,
    ).toBeNull();
  });
});

describe("RunnerMaintenanceService update offers", () => {
  beforeEach(() => {
    vi.stubEnv("PAGES_RUNNER_PUBLIC_URL", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function offered(
    previous: RunnerMaintenanceState,
    settings: Partial<RunnerSettings>,
    message: Record<string, unknown> = {},
  ): Promise<boolean> {
    const doubles = setup(settings);
    doubles.state.mockResolvedValue(previous);
    const reply = await doubles.service.receive("c1", receipt(message));
    return reply.update !== undefined;
  }

  const idle: RunnerMaintenanceState = { requested: false, receipt: null };
  const requested: RunnerMaintenanceState = { requested: true, receipt: null };
  const failure = { status: "failed", targetVersion: RUNNER_RELEASE };

  it("offers nothing without request or automatic updates", async () => {
    expect(await offered(idle, {})).toBe(false);
  });

  it("offers on request", async () => {
    expect(await offered(requested, {})).toBe(true);
  });

  it("offers automatically unless the target already failed", async () => {
    expect(await offered(idle, { automaticUpdates: true })).toBe(true);
    expect(await offered(idle, { automaticUpdates: true }, failure)).toBe(
      false,
    );
  });

  it("offers automatically after a failure of another target", async () => {
    expect(
      await offered(idle, { automaticUpdates: true }, { status: "failed" }),
    ).toBe(true);
  });

  it("withholds a requested update after a new failure only", async () => {
    const sameFailure: RunnerMaintenanceState = {
      requested: true,
      receipt: {
        status: "failed",
      } as unknown as RunnerMaintenanceState["receipt"],
    };
    const otherStatus: RunnerMaintenanceState = {
      requested: true,
      receipt: {
        status: "rolled-back",
      } as unknown as RunnerMaintenanceState["receipt"],
    };

    expect(await offered(requested, {}, failure)).toBe(false);
    expect(await offered(otherStatus, {}, failure)).toBe(false);
    expect(await offered(sameFailure, {}, failure)).toBe(true);
  });
});
