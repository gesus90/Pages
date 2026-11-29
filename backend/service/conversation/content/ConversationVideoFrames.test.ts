import { Readable, Writable } from "node:stream";

import { beforeEach, expect, it, vi } from "vitest";

import { logCaughtError } from "@/backend/logging/Logger";

import {
  FfmpegVideoFrameReader,
  VIDEO_FRAME_COUNT,
  frameMoments,
} from "./ConversationVideoFrames";

const system = vi.hoisted(() => ({
  execFile: vi.fn(),
  mkdtemp: vi.fn(),
  readFile: vi.fn(),
  rm: vi.fn(),
  createWriteStream: vi.fn(),
}));

vi.mock("node:child_process", () => ({ execFile: system.execFile }));
vi.mock("node:fs", () => ({ createWriteStream: system.createWriteStream }));
vi.mock("node:fs/promises", () => ({
  mkdtemp: system.mkdtemp,
  readFile: system.readFile,
  rm: system.rm,
}));
vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function sink(): Writable {
  return new Writable({
    write(chunk, encoding, done) {
      done();
    },
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  system.mkdtemp.mockResolvedValue("/virtual/pages-video-1");
  system.createWriteStream.mockImplementation(sink);
  system.readFile.mockResolvedValue(Buffer.from("jpeg"));
  system.rm.mockResolvedValue(undefined);
});

it("spreads the moments evenly", () => {
  expect(frameMoments(10, 4)).toEqual([2, 4, 6, 8]);
  expect(frameMoments(0, 4)).toEqual([0]);
  expect(frameMoments(Number.NaN, 4)).toEqual([0]);
});

it("reads stills with the known duration", async () => {
  const run = vi.fn(async () => "");
  const reader = new FfmpegVideoFrameReader(run);
  const frames = await reader.frames(() => Readable.from(["x"]), 10);
  expect(frames).toHaveLength(VIDEO_FRAME_COUNT);
  expect(run).toHaveBeenCalledTimes(VIDEO_FRAME_COUNT);
  expect(run).toHaveBeenCalledWith(
    "ffmpeg",
    expect.arrayContaining(["-ss", "2.000"]),
  );
  expect(system.rm).toHaveBeenCalledWith("/virtual/pages-video-1", {
    recursive: true,
    force: true,
  });
});

it("probes the duration when it is unknown", async () => {
  const run = vi.fn(async (program: string) =>
    program === "ffprobe" ? " 5.0\n" : "",
  );
  const frames = await new FfmpegVideoFrameReader(run).frames(
    () => Readable.from(["x"]),
    null,
  );
  expect(frames).toHaveLength(VIDEO_FRAME_COUNT);
  expect(run).toHaveBeenCalledWith("ffprobe", expect.any(Array));
});

it("reads one still when the probe gives no number", async () => {
  const run = vi.fn(async () => "N/A");
  const frames = await new FfmpegVideoFrameReader(run).frames(
    () => Readable.from(["x"]),
    null,
  );
  expect(frames).toHaveLength(1);
});

it("answers null and cleans up when a tool fails", async () => {
  const run = vi.fn(async () => {
    throw new Error("no ffmpeg");
  });
  const frames = await new FfmpegVideoFrameReader(run).frames(
    () => Readable.from(["x"]),
    3,
  );
  expect(frames).toBeNull();
  expect(logCaughtError).toHaveBeenCalled();
  expect(system.rm).toHaveBeenCalled();
});

it("runs the programs with execFile by default", async () => {
  system.execFile.mockImplementation(
    (
      program: string,
      args: string[],
      options: unknown,
      done: (error: Error | null, stdout: string) => void,
    ) => {
      if (program === "ffprobe") done(null, "4");
      else if (system.execFile.mock.calls.length > 3)
        done(new Error("fail"), "");
      else done(null, "");
    },
  );
  const frames = await new FfmpegVideoFrameReader().frames(
    () => Readable.from(["x"]),
    null,
  );
  expect(frames).toBeNull();
  expect(system.execFile).toHaveBeenCalledWith(
    "ffprobe",
    expect.any(Array),
    expect.objectContaining({ timeout: 30_000 }),
    expect.any(Function),
  );
});
