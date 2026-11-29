import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  canProcessRuns,
  hasRunApiOwnership,
  isPagesRunsProcess,
  setRunApiOwnership,
  setRunsOwnership,
} from "@/backend/runtime/RunsMode";
import { logEvent } from "@/backend/logging/Logger";

import { claimRunApiProcessing, claimRunsProcessing } from "./RunsProcessing";

import type { PagesConfig } from "@/backend/config/PagesConfig";

const owners = vi.hoisted(() => ({
  acquire: vi.fn(),
  constructed: [] as unknown[][],
}));

vi.mock("@/backend/runtime/RunsMode", () => ({
  canProcessRuns: vi.fn(),
  hasRunApiOwnership: vi.fn(),
  isPagesRunsProcess: vi.fn(),
  setRunApiOwnership: vi.fn(),
  setRunsOwnership: vi.fn(),
}));
vi.mock("@/backend/logging/Logger", () => ({ logEvent: vi.fn() }));
vi.mock("@/backend/database/repositories/agent/PlanRunOwnerRepository", () => ({
  PlanRunOwnerRepository: class {
    public acquire = owners.acquire;

    public constructor(...args: unknown[]) {
      owners.constructed.push(args);
    }
  },
}));

function configOf(overrides: Partial<PagesConfig> = {}): PagesConfig {
  return {
    firstRun: false,
    databaseUrl: "postgres://db",
    ...overrides,
  } as unknown as PagesConfig;
}

describe("claimRunsProcessing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    owners.constructed.length = 0;
    vi.mocked(isPagesRunsProcess).mockReturnValue(false);
    vi.mocked(canProcessRuns).mockReturnValue(false);
    owners.acquire.mockResolvedValue(true);
  });

  it("skips a process that does not match the configured role", async () => {
    await claimRunsProcessing(configOf({ runsMode: "separate" }));

    expect(owners.constructed).toHaveLength(0);
  });

  it("skips when the process already processes runs", async () => {
    vi.mocked(canProcessRuns).mockReturnValue(true);

    await claimRunsProcessing(configOf());

    expect(owners.constructed).toHaveLength(0);
  });

  it("requires completed setup", async () => {
    await expect(
      claimRunsProcessing(configOf({ firstRun: true })),
    ).rejects.toThrow("completed PostgreSQL setup");
    await expect(
      claimRunsProcessing(configOf({ databaseUrl: undefined })),
    ).rejects.toThrow("completed PostgreSQL setup");
  });

  it("fails when another process owns the engine", async () => {
    owners.acquire.mockResolvedValue(false);

    await expect(claimRunsProcessing(configOf())).rejects.toThrow(
      "Another process owns the plan engine.",
    );
    expect(setRunsOwnership).not.toHaveBeenCalled();
  });

  it("claims ownership in the separate process role", async () => {
    vi.mocked(isPagesRunsProcess).mockReturnValue(true);

    await claimRunsProcessing(configOf({ runsMode: "separate" }));

    expect(setRunsOwnership).toHaveBeenCalledWith(true);
  });

  it("terminates the process when ownership is lost", async () => {
    await claimRunsProcessing(configOf());
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as unknown as never);
    const onLost = owners.constructed[0]?.[1] as () => void;

    onLost();

    expect(setRunsOwnership).toHaveBeenCalledWith(false);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "runs.ownership.lost" }),
    );
    expect(exit).toHaveBeenCalledWith(1);
    exit.mockRestore();
  });
});

describe("claimRunApiProcessing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    owners.constructed.length = 0;
    vi.mocked(isPagesRunsProcess).mockReturnValue(false);
    vi.mocked(hasRunApiOwnership).mockReturnValue(false);
    owners.acquire.mockResolvedValue(true);
  });

  it("skips the runs process, other modes and an existing ownership", async () => {
    vi.mocked(isPagesRunsProcess).mockReturnValue(true);
    await claimRunApiProcessing(configOf({ runsMode: "separate" }));
    vi.mocked(isPagesRunsProcess).mockReturnValue(false);
    await claimRunApiProcessing(configOf({ runsMode: "server" }));
    vi.mocked(hasRunApiOwnership).mockReturnValue(true);
    await claimRunApiProcessing(configOf({ runsMode: "separate" }));

    expect(owners.constructed).toHaveLength(0);
  });

  it("requires PostgreSQL setup", async () => {
    await expect(
      claimRunApiProcessing(configOf({ runsMode: "separate", firstRun: true })),
    ).rejects.toThrow("requires PostgreSQL setup");
    await expect(
      claimRunApiProcessing(
        configOf({ runsMode: "separate", databaseUrl: undefined }),
      ),
    ).rejects.toThrow("requires PostgreSQL setup");
  });

  it("fails when another API owns the bridge", async () => {
    owners.acquire.mockResolvedValue(false);

    await expect(
      claimRunApiProcessing(configOf({ runsMode: "separate" })),
    ).rejects.toThrow("Another API owns the runner bridge.");
  });

  it("claims the API ownership and exits when it is lost", async () => {
    await claimRunApiProcessing(configOf({ runsMode: "separate" }));
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as unknown as never);
    const onLost = owners.constructed[0]?.[1] as () => void;

    onLost();

    expect(setRunApiOwnership).toHaveBeenCalled();
    expect(owners.constructed[0]?.[2]).toBe("api");
    expect(exit).toHaveBeenCalledWith(1);
    exit.mockRestore();
  });
});
