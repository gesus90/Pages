import { describe, expect, it, vi } from "vitest";

import { AgentAssetError } from "@/backend/error/AgentAssetError";
import { AgentError } from "@/backend/error/AgentErrors";

import { FILE_CHUNK_BYTES, RunnerParameterFiles } from "./RunnerParameterFiles";

import type { Mock } from "vitest";
import type { ParameterFileAccess } from "./RunnerParameterFiles";
import type { RunnerAssetCursors } from "./RunnerAssetCursors";
import type { RunnerPagesRequest } from "@/definition/RunnerPagesAccess";

type AssetRequest = Extract<RunnerPagesRequest["request"], { kind: "asset" }>;
type Fields = Record<string, unknown>;

function asset(index: number, fields: Fields = {}): Fields {
  return {
    reference: { link: `link-${index}` },
    file: {
      name: `file-${index}.txt`,
      parameter: "param",
      size: 10,
      digest: "digest",
      asset: { link: `link-${index}` },
    },
    ...fields,
  };
}

type CursorRead = (
  index: number,
  offset: number,
  byteCount: number,
  options: { open: () => Promise<unknown> },
) => Promise<Buffer>;
type Update = (previous: Fields | undefined) => Fields;

interface Doubles {
  readonly parameters: {
    readonly isStreamed: Mock<(entry: Fields) => boolean>;
    readonly readAssetContent: Mock<
      (user: string, entry: Fields) => Promise<Fields>
    >;
    readonly readAsset: Mock<() => Promise<Buffer>>;
    readonly authorizeAsset: Mock<() => Promise<void>>;
    readonly openAsset: Mock<() => Promise<string>>;
  };
  readonly evidence: {
    readonly write: Mock<
      (runId: string, attemptId: string, update: Update) => Promise<void>
    >;
  };
  readonly cursors: {
    readonly read: Mock<CursorRead>;
  };
  readonly files: RunnerParameterFiles;
}

function evidenceUpdate(doubles: Doubles): Update {
  const update = doubles.evidence.write.mock.calls[0]?.[2];
  if (!update) throw new Error("expected an evidence write");
  return update;
}

function build(): Doubles {
  const parameters = {
    isStreamed: vi.fn<(entry: Fields) => boolean>().mockReturnValue(false),
    readAssetContent: vi.fn<(user: string, entry: Fields) => Promise<Fields>>(),
    readAsset: vi.fn<() => Promise<Buffer>>(),
    authorizeAsset: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    openAsset: vi.fn<() => Promise<string>>().mockResolvedValue("stream"),
  };
  const evidence = {
    write: vi
      .fn<(runId: string, attemptId: string, update: Update) => Promise<void>>()
      .mockResolvedValue(undefined),
  };
  const cursors = {
    read: vi.fn<
      Doubles["cursors"]["read"] extends Mock<infer Call> ? Call : never
    >(),
  };
  const files = new RunnerParameterFiles({
    parameters,
    evidence,
  } as unknown as ConstructorParameters<typeof RunnerParameterFiles>[0]);
  return { parameters, evidence, cursors, files };
}

function accessFor(
  doubles: Doubles,
  assets: readonly Fields[] | null,
  fields: Fields = {},
): ParameterFileAccess {
  return {
    attemptId: "attempt",
    run: {
      id: "run",
      userId: "user",
      steps: [{ id: "step", execution: { attemptId: "execution-attempt" } }],
    },
    remote: {
      step: { id: "step" },
      parameters: assets ? { assets } : undefined,
    },
    cursors: doubles.cursors as unknown as RunnerAssetCursors,
    ...fields,
  } as unknown as ParameterFileAccess;
}

function request(index: number, offset: number): AssetRequest {
  return { kind: "asset", index, offset } as unknown as AssetRequest;
}

describe("RunnerParameterFiles.manifest", () => {
  it("requires prepared parameters", async () => {
    const doubles = build();
    await expect(
      doubles.files.manifest(accessFor(doubles, null)),
    ).rejects.toMatchObject({ code: "plan_mcp_unavailable" });
  });

  it("lists files with text extracts only where a model may read them", async () => {
    const doubles = build();
    doubles.parameters.isStreamed.mockImplementation(
      (entry: Fields) => entry === streamed,
    );
    const streamed = asset(0);
    const extract = asset(1);
    const plain = asset(2);
    const binary = asset(3);
    doubles.parameters.readAssetContent.mockImplementation(
      async (user: string, entry: Fields) => {
        if (entry === extract)
          return {
            content: {
              type: "text",
              representation: "text-extract",
              text: "words",
            },
          };
        if (entry === plain)
          return {
            content: { type: "text", representation: "raw", text: "raw" },
          };
        return { content: { type: "image" } };
      },
    );
    const manifest = (await doubles.files.manifest(
      accessFor(doubles, [streamed, extract, plain, binary]),
    )) as { files: Fields[] };
    expect(manifest.files.map((file) => file.textExtract)).toEqual([
      undefined,
      "words",
      undefined,
      undefined,
    ]);
    expect(doubles.parameters.readAssetContent).toHaveBeenCalledTimes(3);
  });

  it("rejects a manifest beyond one message", async () => {
    const doubles = build();
    doubles.parameters.readAssetContent.mockResolvedValue({
      content: {
        type: "text",
        representation: "text-extract",
        text: "x".repeat(1024 * 1024),
      },
    });
    await expect(
      doubles.files.manifest(accessFor(doubles, [asset(0)])),
    ).rejects.toBeInstanceOf(AgentAssetError);
  });
});

describe("RunnerParameterFiles.chunk with a buffered file", () => {
  it("rejects an unknown file", async () => {
    const doubles = build();
    await expect(
      doubles.files.chunk(accessFor(doubles, null), request(0, 0)),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
    await expect(
      doubles.files.chunk(accessFor(doubles, [asset(0)]), request(5, 0)),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });

  it("serves a chunk and records the file as received", async () => {
    const doubles = build();
    doubles.parameters.readAsset.mockResolvedValue(Buffer.from("hello"));
    const answer = await doubles.files.chunk(
      accessFor(doubles, [asset(0)]),
      request(0, 0),
    );
    expect(answer).toEqual({
      base64: Buffer.from("hello").toString("base64"),
      size: 5,
      done: true,
    });
    const update = evidenceUpdate(doubles);
    expect(doubles.evidence.write.mock.calls[0]?.slice(0, 2)).toEqual([
      "run",
      "attempt",
    ]);
    expect(update(undefined)).toMatchObject({
      pages: "active",
      events: [],
      files: [expect.objectContaining({ name: "file-0.txt" })],
    });
  });

  it("replaces earlier evidence of the same file and keeps other files", async () => {
    const doubles = build();
    doubles.parameters.readAsset.mockResolvedValue(Buffer.from("hello"));
    await doubles.files.chunk(accessFor(doubles, [asset(0)]), request(0, 0));
    const update = evidenceUpdate(doubles);
    const result = update({
      events: ["event"],
      files: [
        { asset: { link: "link-0" }, parameter: "param", name: "old" },
        { asset: { link: "link-0" }, parameter: "other", name: "other-param" },
        { asset: { link: "link-9" }, parameter: "param", name: "other-link" },
        { name: "no-asset" },
      ],
    });
    expect(result.events).toEqual(["event"]);
    expect((result.files as Fields[]).map((file) => file.name)).toEqual([
      "other-param",
      "other-link",
      "no-asset",
      "file-0.txt",
    ]);
    expect(update({ files: undefined, events: undefined }).files).toHaveLength(
      1,
    );
  });
});

describe("RunnerParameterFiles.chunk offsets and attempts", () => {
  it("continues a file at an offset and reports it incomplete", async () => {
    const doubles = build();
    doubles.parameters.readAsset.mockResolvedValue(
      Buffer.alloc(FILE_CHUNK_BYTES + 100, 1),
    );
    const first = (await doubles.files.chunk(
      accessFor(doubles, [asset(0)]),
      request(0, 0),
    )) as { done: boolean; size: number };
    expect(first).toMatchObject({ done: false, size: FILE_CHUNK_BYTES + 100 });
    const last = (await doubles.files.chunk(
      accessFor(doubles, [asset(0)]),
      request(0, FILE_CHUNK_BYTES),
    )) as { done: boolean };
    expect(last.done).toBe(true);
  });

  it("rejects an offset beyond the file", async () => {
    const doubles = build();
    doubles.parameters.readAsset.mockResolvedValue(Buffer.from("abc"));
    await expect(
      doubles.files.chunk(accessFor(doubles, [asset(0)]), request(0, 4)),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });

  it("takes the attempt from the step when the access has none", async () => {
    const doubles = build();
    doubles.parameters.readAsset.mockResolvedValue(Buffer.from("abc"));
    await doubles.files.chunk(
      accessFor(doubles, [asset(0)], { attemptId: undefined }),
      request(0, 0),
    );
    expect(doubles.evidence.write.mock.calls[0]?.[1]).toBe("execution-attempt");
  });

  it("requires a known attempt", async () => {
    const doubles = build();
    doubles.parameters.readAsset.mockResolvedValue(Buffer.from("abc"));
    const access = accessFor(doubles, [asset(0)], {
      attemptId: undefined,
      run: { id: "run", userId: "user", steps: [{ id: "other" }] },
    });
    await expect(
      doubles.files.chunk(access, request(0, 0)),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
    const withoutExecution = accessFor(doubles, [asset(0)], {
      attemptId: undefined,
      run: { id: "run", userId: "user", steps: [{ id: "step" }] },
    });
    await expect(
      doubles.files.chunk(withoutExecution, request(0, 0)),
    ).rejects.toMatchObject({ code: "plan_context_changed" });
  });
});

describe("RunnerParameterFiles.chunk with a streamed file", () => {
  function streamedBuild(): Doubles {
    const doubles = build();
    doubles.parameters.isStreamed.mockReturnValue(true);
    doubles.cursors.read.mockImplementation(
      async (
        index: number,
        offset: number,
        byteCount: number,
        options: { open: () => Promise<unknown> },
      ) => {
        await options.open();
        return Buffer.from("12345");
      },
    );
    return doubles;
  }

  it("reads through the cursors and records evidence at the start only", async () => {
    const doubles = streamedBuild();
    const access = accessFor(doubles, [asset(0)]);
    const first = await doubles.files.chunk(access, request(0, 0));
    expect(first).toMatchObject({ size: 10, done: false });
    expect(doubles.parameters.authorizeAsset).toHaveBeenCalled();
    expect(doubles.parameters.openAsset).toHaveBeenCalled();
    expect(doubles.cursors.read).toHaveBeenCalledWith(
      0,
      0,
      FILE_CHUNK_BYTES,
      expect.objectContaining({ size: 10, digest: "digest" }),
    );
    const next = await doubles.files.chunk(access, request(0, 5));
    expect(next).toMatchObject({ done: true });
    expect(doubles.evidence.write).toHaveBeenCalledTimes(1);
  });

  it("reports a plain agent error with the file it concerns", async () => {
    const doubles = streamedBuild();
    doubles.parameters.authorizeAsset.mockRejectedValue(
      new AgentError("plan_context_changed"),
    );
    const failure = await doubles.files
      .chunk(accessFor(doubles, [asset(0)]), request(0, 0))
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AgentAssetError);
    expect(failure).toMatchObject({
      code: "plan_context_changed",
      fileName: "file-0.txt",
    });
  });

  it("passes asset errors and unexpected errors through", async () => {
    const doubles = streamedBuild();
    const original = new AgentAssetError(
      "parameter_asset_unavailable",
      { link: "x" } as unknown as ConstructorParameters<
        typeof AgentAssetError
      >[1],
      "name",
    );
    doubles.parameters.authorizeAsset.mockRejectedValueOnce(original);
    await expect(
      doubles.files.chunk(accessFor(doubles, [asset(0)]), request(0, 0)),
    ).rejects.toBe(original);
    const unexpected = new Error("disk");
    doubles.parameters.authorizeAsset.mockRejectedValueOnce(unexpected);
    await expect(
      doubles.files.chunk(accessFor(doubles, [asset(0)]), request(0, 0)),
    ).rejects.toBe(unexpected);
  });
});
