import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanScriptRun } from "@/backend/agents/AgentPlanScriptRunInput";
import {
  readLocalRecord,
  writeLocalRecord,
} from "@/backend/agents/local/LocalSessionFiles";

import {
  controlOwnedScript,
  executeOwnedScript,
  readOwnedScript,
  settleUnstartedScript,
} from "./AgentPlanScriptOwner";
import { removeScriptResources } from "./AgentPlanScriptResources";

function cast<Target>(value: unknown): Target {
  return value as Target;
}

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  execFile: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({ readFile: mocks.readFile }));
vi.mock("node:child_process", () => ({ execFile: mocks.execFile }));
vi.mock("@/backend/agents/AgentPlanScriptRunInput", () => ({
  readPlanScriptRun: vi.fn(),
}));
vi.mock("@/backend/agents/local/LocalSessionOwnership", () => ({
  localManagerEnvironment: () => ({ manager: "env" }),
}));
vi.mock("@/backend/agents/local/LocalSessionFiles", () => ({
  readLocalRecord: vi.fn(),
  writeLocalRecord: vi.fn(),
}));
vi.mock("./AgentPlanScriptResources", () => ({
  removeScriptResources: vi.fn(),
  scriptRuntimeDirectory: (id: string) => `/runtime/${id}`,
}));

function missing(): Error {
  return Object.assign(new Error("missing"), { code: "ENOENT" });
}

/** The stdout of `systemctl show` for the transient owner unit. */
function unitIs(...properties: string[]): void {
  mocks.execFile.mockImplementation(
    (
      file: string,
      args: string[],
      options: unknown,
      callback: (error: null, result: { stdout: string }) => void,
    ) => callback(null, { stdout: `${properties.join("\n")}\n` }),
  );
}

function record(overrides: Record<string, unknown> = {}): never {
  return cast<never>({
    instanceId: "inst",
    runnerOwned: false,
    runnerJob: null,
    closeout: "pending",
    processId: null,
    failure: null,
    temporaryScope: undefined,
    ...overrides,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readFile.mockResolvedValue("inst");
  vi.mocked(readLocalRecord).mockResolvedValue({ raw: true });
  vi.mocked(readPlanScriptRun).mockReturnValue(cast<never>({ progress: true }));
});

describe("readOwnedScript", () => {
  it("reads the capture of the owner", async () => {
    await expect(readOwnedScript("inst")).resolves.toEqual({ progress: true });
    expect(readLocalRecord).toHaveBeenCalledWith("/runtime/inst/progress.json");
  });

  it("finds nothing for a missing capture", async () => {
    mocks.readFile.mockRejectedValue(missing());
    await expect(readOwnedScript("inst")).resolves.toBeNull();
  });

  it("refuses a foreign owner and other failures", async () => {
    mocks.readFile.mockResolvedValue("other");
    await expect(readOwnedScript("inst")).rejects.toThrow("owner mismatch");
    mocks.readFile.mockRejectedValue("plain");
    await expect(readOwnedScript("inst")).rejects.toBe("plain");
    mocks.readFile.mockRejectedValue(new Error("no code"));
    await expect(readOwnedScript("inst")).rejects.toThrow("no code");
  });
});

describe("controlOwnedScript", () => {
  it("persists the intent of an owned script", async () => {
    await controlOwnedScript("inst", "pause");
    expect(writeLocalRecord).toHaveBeenCalledWith(
      "/runtime/inst/control.json",
      { action: "pause" },
    );
  });

  it("controls nothing without an owner marker", async () => {
    mocks.readFile.mockResolvedValue("other");
    await controlOwnedScript("inst", "stop");
    mocks.readFile.mockRejectedValue(missing());
    await controlOwnedScript("inst", "stop");
    expect(writeLocalRecord).not.toHaveBeenCalled();
  });

  it("rethrows an unreadable marker", async () => {
    mocks.readFile.mockRejectedValue(new Error("denied"));
    await expect(controlOwnedScript("inst", "stop")).rejects.toThrow("denied");
    mocks.readFile.mockRejectedValue("plain");
    await expect(controlOwnedScript("inst", "stop")).rejects.toBe("plain");
  });
});

describe("settleUnstartedScript", () => {
  it("keeps records the runner or a process owns", async () => {
    for (const owned of [
      record({ runnerOwned: true }),
      record({ runnerJob: "job" }),
      record({ closeout: "confirmed" }),
      record({ processId: 4 }),
    ])
      await expect(settleUnstartedScript(owned)).resolves.toBe(owned);
  });

  it("adopts a capture that already ended", async () => {
    vi.mocked(readPlanScriptRun).mockReturnValue(cast<never>({ endedAt: "t" }));
    await expect(settleUnstartedScript(record())).resolves.toEqual({
      endedAt: "t",
    });
  });

  it("keeps a capture with a process or a live unit", async () => {
    const pending = record();
    vi.mocked(readPlanScriptRun).mockReturnValue(cast<never>({ processId: 9 }));
    await expect(settleUnstartedScript(pending)).resolves.toBe(pending);
    vi.mocked(readPlanScriptRun).mockReturnValue(
      cast<never>({ processId: null }),
    );
    unitIs("LoadState=loaded", "ActiveState=active");
    await expect(settleUnstartedScript(pending)).resolves.toBe(pending);
  });

  it.each([
    ["LoadState=not-found", "ActiveState=inactive"],
    ["LoadState=loaded", "ActiveState=inactive"],
    ["LoadState=loaded", "ActiveState=failed"],
  ])("confirms the closeout without a live unit (%s)", async (...state) => {
    vi.mocked(readPlanScriptRun).mockReturnValue(
      cast<never>({ processId: null }),
    );
    unitIs(...state);
    const settled = await settleUnstartedScript(record());
    expect(settled).toMatchObject({
      closeout: "confirmed",
      failure: "cancelled",
    });
    expect(removeScriptResources).toHaveBeenCalledWith("inst", undefined);
  });

  it("settles an attempt that left no capture", async () => {
    mocks.readFile.mockRejectedValue(missing());
    const settled = await settleUnstartedScript(
      record({ failure: "earlier" }),
      "interrupted",
    );
    expect(settled).toMatchObject({
      failure: "earlier",
      closeout: "confirmed",
    });
  });

  it("reports a failed cleanup", async () => {
    mocks.readFile.mockRejectedValue(missing());
    vi.mocked(removeScriptResources).mockRejectedValue(new Error("busy"));
    await expect(settleUnstartedScript(record())).resolves.toMatchObject({
      failure: "cleanup",
      closeout: "failed",
    });
  });
});

function request(signal = new AbortController().signal): never {
  return cast<never>({ record: record(), signal, save: vi.fn() });
}

describe("executeOwnedScript", () => {
  it("refuses a script without a legacy capture", async () => {
    mocks.readFile.mockRejectedValue(missing());
    await expect(executeOwnedScript(request())).rejects.toThrow(
      "Legacy script capture unavailable",
    );
  });

  it("returns the capture of an ended script", async () => {
    const ended = { endedAt: "t" };
    vi.mocked(readPlanScriptRun).mockReturnValue(ended as never);
    const input = request();
    await expect(executeOwnedScript(input)).resolves.toBe(ended);
    expect((input as unknown as { save: unknown }).save).toHaveBeenCalledWith(
      ended,
    );
  });

  it("follows a live script until it ends and stops it once aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    vi.mocked(readPlanScriptRun)
      .mockReturnValueOnce(cast<never>({ processId: 1 }))
      .mockReturnValueOnce(cast<never>({ processId: 1 }))
      .mockReturnValueOnce(cast<never>({ processId: 1 }))
      .mockReturnValue(cast<never>({ endedAt: "t" }));
    unitIs("LoadState=loaded", "ActiveState=active");
    await expect(
      executeOwnedScript(request(controller.signal)),
    ).resolves.toEqual({ endedAt: "t" });
    expect(writeLocalRecord).toHaveBeenCalledWith(
      "/runtime/inst/control.json",
      { action: "stop" },
    );
  });

  it("fails when the capture vanishes", async () => {
    vi.mocked(readPlanScriptRun).mockReturnValueOnce(
      cast<never>({ processId: 1 }),
    );
    mocks.readFile.mockResolvedValueOnce("inst").mockRejectedValue(missing());
    await expect(executeOwnedScript(request())).rejects.toThrow(
      "Script capture unavailable",
    );
  });
});

describe("executeOwnedScript without a live owner", () => {
  it("settles a script whose owner unit is gone", async () => {
    vi.mocked(readPlanScriptRun).mockReturnValue(
      cast<never>({
        instanceId: "inst",
        closeout: "pending",
        processId: null,
        runnerOwned: false,
        runnerJob: null,
      }),
    );
    unitIs("LoadState=not-found");
    await expect(executeOwnedScript(request())).resolves.toMatchObject({
      closeout: "confirmed",
      failure: "interrupted",
    });
  });

  it("reports an interrupted script whose owner lives on in a process", async () => {
    vi.mocked(readPlanScriptRun).mockReturnValue(
      cast<never>({
        instanceId: "inst",
        closeout: "pending",
        processId: 5,
      }),
    );
    unitIs("LoadState=not-found");
    await expect(executeOwnedScript(request())).resolves.toMatchObject({
      closeout: "failed",
      failure: "interrupted",
    });
  });

  it("settles a stopped attempt that never spawned", async () => {
    const controller = new AbortController();
    controller.abort();
    vi.mocked(readPlanScriptRun).mockReturnValue(
      cast<never>({
        instanceId: "inst",
        closeout: "pending",
        processId: null,
        runnerOwned: false,
        runnerJob: null,
      }),
    );
    // The owner unit dies between the follow-up check and the settlement.
    const reply =
      (stdout: string) =>
      (
        file: string,
        args: string[],
        options: unknown,
        callback: (error: null, result: { stdout: string }) => void,
      ) =>
        callback(null, { stdout });
    mocks.execFile
      .mockImplementationOnce(reply("LoadState=loaded\nActiveState=active"))
      .mockImplementation(reply("LoadState=not-found"));
    await expect(
      executeOwnedScript(request(controller.signal)),
    ).resolves.toMatchObject({ closeout: "confirmed", failure: "cancelled" });
  });

  it("keeps following a stopped attempt whose owner unit is alive", async () => {
    const controller = new AbortController();
    controller.abort();
    const pending = {
      instanceId: "inst",
      closeout: "pending",
      processId: null,
      runnerOwned: false,
      runnerJob: null,
    };
    vi.mocked(readPlanScriptRun)
      .mockReturnValueOnce(pending as never)
      .mockReturnValueOnce(pending as never)
      .mockReturnValueOnce(pending as never)
      .mockReturnValue(cast<never>({ endedAt: "t" }));
    unitIs("LoadState=loaded", "ActiveState=active");
    await expect(
      executeOwnedScript(request(controller.signal)),
    ).resolves.toEqual({ endedAt: "t" });
  });
});
