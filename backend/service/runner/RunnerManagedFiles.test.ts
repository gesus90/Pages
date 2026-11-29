import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanSnapshot } from "@/backend/service/agents/AgentPlanSnapshot";

import { RunnerManagedFiles } from "./RunnerManagedFiles";

import type { RunnerJob } from "@/definition/RunnerProtocol";
import type { RunnerPagesRequest } from "@/definition/RunnerPagesAccess";

const shared = vi.hoisted(() => ({
  cursors: [] as {
    read: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }[],
  manifest: vi.fn(),
  chunk: vi.fn(),
}));

vi.mock("./RunnerAssetCursors", () => ({
  RunnerAssetCursors: class {
    public readonly read = vi.fn(
      async (
        ...args: [number, number, number, { open: () => Promise<unknown> }]
      ) => {
        await args[3].open();
        return Buffer.from("streamed");
      },
    );

    public readonly close = vi.fn();

    public constructor() {
      shared.cursors.push(this);
    }
  },
}));

vi.mock("./RunnerParameterFiles", () => ({
  FILE_CHUNK_BYTES: 4,
  RunnerParameterFiles: class {
    public readonly manifest = shared.manifest;

    public readonly chunk = shared.chunk;
  },
}));

vi.mock("@/backend/service/agents/AgentAssetRemoteFile", () => ({
  remoteAssetFile: (
    parameter: string,
    source: unknown,
    file: { original: { digest: string; size: number } },
  ) => ({
    parameter,
    source,
    digest: file.original.digest,
    size: file.original.size,
  }),
}));

vi.mock("@/backend/service/agents/AgentPlanSnapshot", () => ({
  readPlanSnapshot: vi.fn((input: unknown) => input),
}));

type FilesDependencies = ConstructorParameters<typeof RunnerManagedFiles>[0];
type Mock = ReturnType<typeof vi.fn<(...args: never[]) => unknown>>;
type Request = RunnerPagesRequest["request"];

interface Doubles {
  readonly files: RunnerManagedFiles;
  readonly findRun: Mock;
  readonly snapshot: Mock;
  readonly readBody: Mock;
  readonly authorize: Mock;
  readonly readTicketAssets: Mock;
  readonly write: Mock;
}

function setup(): Doubles {
  const findRun = vi.fn().mockResolvedValue({
    id: "run-1",
    planId: "p1",
    userId: "u1",
  });
  const snapshot = vi.fn().mockResolvedValue(snapshotOf());
  const readBody = vi.fn();
  const authorize = vi.fn().mockResolvedValue(undefined);
  const readTicketAssets = vi.fn().mockResolvedValue([]);
  const write = vi.fn().mockResolvedValue(undefined);
  const dependencies = {
    runs: { find: findRun, snapshot },
    readBody,
    parameters: { authorize },
    local: { readTicketAssets },
    evidence: { write },
  } as unknown as FilesDependencies;
  return {
    files: new RunnerManagedFiles(dependencies),
    findRun,
    snapshot,
    readBody,
    authorize,
    readTicketAssets,
    write,
  };
}

function snapshotOf(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    plan: { id: "p1", projectId: "project" },
    steps: [
      {
        step: { id: "step" },
        prepared: { parameters: { assetInputs: ["input-1"] } },
      },
    ],
    ...overrides,
  };
}

function jobOf(overrides: Record<string, unknown> = {}): RunnerJob {
  return {
    jobId: "job-1",
    sessionId: "s",
    status: "running",
    plan: { runId: "run-1", stepId: "step", attemptId: "attempt" },
    ...overrides,
  } as unknown as RunnerJob;
}

const prepare = { kind: "prepare" } as unknown as Request;

function asset(index: number, offset: number): Request {
  return { kind: "asset", index, offset } as unknown as Request;
}

function ticketFile(overrides: Record<string, unknown> = {}): unknown {
  return {
    parameter: "param",
    asset: "asset-1",
    fileName: "a.txt",
    content: { type: "file", reason: "binary" },
    original: { digest: "d1", size: 8, mimeType: "text/plain" },
    bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    ...overrides,
  };
}

beforeEach(() => {
  shared.cursors.length = 0;
  shared.manifest.mockReset();
  shared.chunk.mockReset();
  vi.mocked(readPlanSnapshot).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RunnerManagedFiles access checks", () => {
  it("rejects requests that need no files", async () => {
    const doubles = setup();

    await expect(
      doubles.files.receive(jobOf({ plan: undefined }), prepare),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
    await expect(
      doubles.files.receive(jobOf(), { kind: "lease" } as unknown as Request),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });

  it("requires the run and a matching plan", async () => {
    const doubles = setup();
    doubles.findRun.mockResolvedValueOnce(null);
    await expect(doubles.files.receive(jobOf(), prepare)).rejects.toMatchObject(
      { code: "plan_run_unavailable" },
    );

    doubles.snapshot.mockResolvedValue(snapshotOf({ plan: { id: "other" } }));
    await expect(doubles.files.receive(jobOf(), prepare)).rejects.toMatchObject(
      { code: "plan_context_changed" },
    );
  });

  it("reads a frozen snapshot from the job body reference", async () => {
    const doubles = setup();
    doubles.readBody.mockResolvedValue(JSON.stringify(snapshotOf()));

    await doubles.files.receive(
      jobOf({ execution: { managed: { files: "ref" } } }),
      prepare,
    );

    expect(doubles.readBody).toHaveBeenCalledWith("ref");
    expect(doubles.snapshot).not.toHaveBeenCalled();
  });
});

describe("RunnerManagedFiles remote steps", () => {
  const remote = {
    step: { id: "step" },
    parameters: { files: [] },
    target: { connectionId: "c1" },
  };

  function remoteSnapshot(
    entry: Record<string, unknown> = remote,
  ): Record<string, unknown> {
    return snapshotOf({ remoteSteps: [entry] });
  }

  it("serves the manifest of the remote parameters", async () => {
    const doubles = setup();
    doubles.snapshot.mockResolvedValue(remoteSnapshot());
    shared.manifest.mockResolvedValue({ files: ["m"] });

    await expect(doubles.files.receive(jobOf(), prepare)).resolves.toEqual({
      files: ["m"],
    });
    expect(doubles.authorize).toHaveBeenCalledWith("u1", remote.parameters, {
      projectId: "project",
      target: remote.target,
    });
    expect(shared.manifest).toHaveBeenCalledWith(
      expect.objectContaining({ attemptId: "attempt" }),
    );
  });

  it("serves chunks for the recording attempt", async () => {
    const doubles = setup();
    doubles.snapshot.mockResolvedValue(remoteSnapshot());
    shared.chunk.mockResolvedValue({ done: true });
    const request = asset(0, 0);

    await doubles.files.receive(
      jobOf({
        plan: {
          runId: "run-1",
          stepId: "step",
          attemptId: "attempt",
          recordingAttemptId: "recording",
        },
      }),
      request,
    );

    expect(shared.chunk).toHaveBeenCalledWith(
      expect.objectContaining({ attemptId: "recording" }),
      request,
    );
  });

  it("serves local files for a remote step without parameters", async () => {
    const doubles = setup();
    doubles.snapshot.mockResolvedValue(
      remoteSnapshot({ ...remote, parameters: undefined }),
    );

    await expect(doubles.files.receive(jobOf(), prepare)).resolves.toEqual({
      files: [],
    });
    expect(doubles.authorize).not.toHaveBeenCalled();
  });
});

describe("RunnerManagedFiles local files", () => {
  it("lists the manifest, including text extracts", async () => {
    const doubles = setup();
    doubles.readTicketAssets.mockResolvedValue([
      ticketFile({
        content: { type: "text", representation: "text-extract", text: "hi" },
      }),
      ticketFile({
        content: { type: "text", representation: "verbatim", text: "x" },
      }),
      ticketFile(),
    ]);

    const reply = (await doubles.files.receive(jobOf(), prepare)) as {
      files: { textExtract?: string }[];
    };

    expect(reply.files.map((file) => file.textExtract)).toEqual([
      "hi",
      undefined,
      undefined,
    ]);
    expect(doubles.readTicketAssets).toHaveBeenCalledWith("u1", ["input-1"]);
  });

  it("uses no inputs for an unknown step", async () => {
    const doubles = setup();

    await doubles.files.receive(
      jobOf({ plan: { runId: "run-1", stepId: "other", attemptId: "a" } }),
      prepare,
    );

    expect(doubles.readTicketAssets).toHaveBeenCalledWith("u1", []);
  });

  it("refuses a file without a stored original", async () => {
    const doubles = setup();
    doubles.readTicketAssets.mockResolvedValue([
      ticketFile({ original: undefined }),
    ]);

    await expect(doubles.files.receive(jobOf(), prepare)).rejects.toMatchObject(
      { code: "parameter_asset_transfer_unsupported" },
    );
  });

  it("refuses an unknown file index", async () => {
    const doubles = setup();
    doubles.readTicketAssets.mockResolvedValue([ticketFile()]);

    await expect(
      doubles.files.receive(jobOf(), asset(1, 0)),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });

  it("serves a chunk of in-memory bytes and records the evidence", async () => {
    const doubles = setup();
    doubles.readTicketAssets.mockResolvedValue([ticketFile()]);

    const first = await doubles.files.receive(jobOf(), asset(0, 0));
    const last = await doubles.files.receive(jobOf(), asset(0, 4));

    expect(first).toEqual({
      base64: Buffer.from([1, 2, 3, 4]).toString("base64"),
      size: 8,
      done: false,
    });
    expect(last).toMatchObject({ done: true });
    expect(doubles.write).toHaveBeenCalledWith(
      "run-1",
      "attempt",
      expect.any(Function),
    );
  });
});

describe("RunnerManagedFiles evidence", () => {
  it("merges evidence without duplicating the file", async () => {
    const doubles = setup();
    doubles.readTicketAssets.mockResolvedValue([ticketFile()]);
    await doubles.files.receive(
      jobOf({
        plan: {
          runId: "run-1",
          stepId: "step",
          attemptId: "attempt",
          recordingAttemptId: "recording",
        },
      }),
      asset(0, 0),
    );
    const [, attempt, update] = doubles.write.mock.calls[0] as unknown as [
      string,
      string,
      (previous: unknown) => unknown,
    ];
    const kept = { digest: "other" };

    expect(attempt).toBe("recording");
    expect(update(undefined)).toMatchObject({
      pages: "active",
      events: [],
      files: [{ digest: "d1" }],
    });
    expect(
      update({ events: ["e"], files: [kept, { digest: "d1" }] }),
    ).toMatchObject({
      events: ["e"],
      files: [kept, { digest: "d1" }],
    });
    expect(update({ events: ["e"] })).toMatchObject({
      files: [{ digest: "d1" }],
    });
  });

  it("refuses an offset beyond the file", async () => {
    const doubles = setup();
    doubles.readTicketAssets.mockResolvedValue([ticketFile()]);

    await expect(
      doubles.files.receive(jobOf(), asset(0, 9)),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });
});

describe("RunnerManagedFiles streamed files", () => {
  it("streams a file that has no bytes in memory", async () => {
    const doubles = setup();
    const open = vi.fn().mockResolvedValue(Readable.from(["x"]));
    doubles.readTicketAssets.mockResolvedValue([
      ticketFile({ bytes: undefined, open }),
    ]);

    const reply = await doubles.files.receive(jobOf(), asset(0, 0));

    expect(open).toHaveBeenCalled();
    expect(reply).toMatchObject({
      base64: Buffer.from("streamed").toString("base64"),
      done: true,
    });
  });

  it("refuses a file without bytes or stream", async () => {
    const doubles = setup();
    doubles.readTicketAssets.mockResolvedValue([
      ticketFile({ bytes: undefined }),
    ]);

    await expect(
      doubles.files.receive(jobOf(), asset(0, 0)),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });

  it("refuses a source that is not a readable stream", async () => {
    const doubles = setup();
    doubles.readTicketAssets.mockResolvedValue([
      ticketFile({ bytes: undefined, open: async () => "not a stream" }),
    ]);

    await expect(
      doubles.files.receive(jobOf(), asset(0, 0)),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });
});

describe("RunnerManagedFiles cursors", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  it("shares one cursor set per job and closes it on request", async () => {
    const doubles = setup();

    await doubles.files.receive(jobOf(), prepare);
    await doubles.files.receive(jobOf(), prepare);
    doubles.files.close("job-1");
    doubles.files.close("job-1");

    expect(shared.cursors).toHaveLength(1);
    expect(shared.cursors[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("closes cursors of jobs that stayed idle for a minute", async () => {
    const doubles = setup();
    await doubles.files.receive(jobOf({ jobId: "old" }), prepare);
    vi.setSystemTime(Date.now() + 30_000);
    await doubles.files.receive(jobOf({ jobId: "recent" }), prepare);
    vi.setSystemTime(Date.now() + 30_001);

    await doubles.files.receive(jobOf({ jobId: "new" }), prepare);

    expect(shared.cursors[0]?.close).toHaveBeenCalledTimes(1);
    expect(shared.cursors[1]?.close).toHaveBeenCalledTimes(0);
  });
});
