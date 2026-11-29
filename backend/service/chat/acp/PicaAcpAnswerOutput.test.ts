import { beforeEach, expect, it, vi } from "vitest";

const logs = vi.hoisted(() => ({ logCaughtError: vi.fn() }));

vi.mock("@/backend/logging/Logger", () => logs);

import { PicaAcpAnswerOutput } from "./PicaAcpAnswerOutput";

import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { PicaAnswerFiles } from "./PicaAcpAnswerOutput";
import type { Mock } from "vitest";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const job = { actor: { id: "u1" }, sessionId: "s1", id: "j1" };

function filesOf(withRemoval = true): {
  claim: Mock<() => Promise<void>>;
  discard: Mock<() => Promise<void>>;
  files: PicaAnswerFiles;
  removeStaged: Mock<() => Promise<void>>;
  stage: Mock<
    (run: unknown, file: { fileName: string }) => Promise<{ id: string }>
  >;
} {
  const stage = vi.fn(async (run: unknown, file: { fileName: string }) => {
    void run;
    return { id: `id-${file.fileName}` };
  });
  const claim = vi.fn(async () => undefined);
  const discard = vi.fn(async () => undefined);
  const removeStaged = vi.fn(async () => undefined);
  const files = doubleOf<PicaAnswerFiles>({
    stage,
    claim,
    discard,
    ...(withRemoval ? { removeStaged } : {}),
  });
  return { claim, discard, files, removeStaged, stage };
}

const image = (mimeType = "image/png", content = "aGk="): ContentBlock => ({
  type: "image",
  mimeType,
  data: content,
});

const resource = (
  resourceBody: { uri: string } & ({ text: string } | { blob: string }),
): ContentBlock => ({ type: "resource", resource: resourceBody });

beforeEach(() => {
  logs.logCaughtError.mockClear();
});

it("keeps one private staging run per turn", () => {
  const output = new PicaAcpAnswerOutput(undefined, job);

  const first = output.runId(1);

  expect(output.runId(1)).toBe(first);
  expect(output.runId(2)).not.toBe(first);
});

it("stores an image block under its extension", async () => {
  const { files, stage } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);

  output.take(1, image("image/jpeg"));
  await output.settle(1);

  expect(stage).toHaveBeenCalledWith(
    { userId: "u1", sessionId: "s1", runId: output.runId(1) },
    expect.objectContaining({
      fileName: "pica-bild-1.jpg",
      bytes: Buffer.from("hi"),
      extensions: new Set(["jpg"]),
    }),
  );
});

it("stores GIF blocks under their extension", async () => {
  const { files, stage } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);
  output.take(1, image("image/gif"));
  await output.settle(1);
  expect(stage.mock.calls[0]?.[1].fileName).toBe("pica-bild-1.gif");
});

it("stores a text resource named by its URI and a blob resource", async () => {
  const { files, stage } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);

  output.take(1, resource({ uri: "file:///a/b%20c.md?x=1#y", text: "# t" }));
  output.take(1, resource({ uri: "x://y/", blob: "aGk=" }));
  output.take(1, resource({ uri: "x://y/%E0%A4%A", text: "t" }));
  await output.settle(1);

  const names = stage.mock.calls.map((call) => call[1].fileName);
  expect(names).toEqual(["b c.md", "pica-datei-2.txt", "pica-datei-3.txt"]);
  expect(stage.mock.calls[1]?.[1]).toMatchObject({ bytes: Buffer.from("hi") });
  expect(logs.logCaughtError).toHaveBeenCalledTimes(1);
});

it("ignores blocks that are no files", () => {
  const { files, stage } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);

  output.take(1, { type: "text", text: "x" });
  output.take(1, {
    type: "resource_link",
    name: "n",
    uri: "u",
  });

  expect(stage).not.toHaveBeenCalled();
});

it("reports an image it cannot store", async () => {
  const { files } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);

  output.take(1, image("image/bmp"));
  output.take(2, image("image/png", ""));

  await expect(output.settle(1)).rejects.toThrow("IMAGE_INVALID");
  await expect(output.settle(2)).rejects.toThrow("IMAGE_INVALID");
});

it("reports files when no store is available", async () => {
  const output = new PicaAcpAnswerOutput(undefined, job);

  output.take(1, image());

  await expect(output.settle(1)).rejects.toThrow("ANSWER_FILES_UNAVAILABLE");
});

it("reports a refused file after logging its cause", async () => {
  const { files, stage } = filesOf();
  stage.mockRejectedValueOnce(new Error("refused"));
  const output = new PicaAcpAnswerOutput(files, job);

  output.take(1, image());

  await expect(output.settle(1)).rejects.toThrow("ANSWER_FILE_FAILED");
  expect(logs.logCaughtError).toHaveBeenCalledWith(
    "PicaAcpAnswerOutput",
    expect.any(Error),
  );
});

it("settles a turn without tasks", async () => {
  await expect(
    new PicaAcpAnswerOutput(undefined, job).settle(1),
  ).resolves.toBeUndefined();
});

it("claims the files of a turn and closes it", async () => {
  const { claim, discard, files } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);

  output.take(1, image());
  await output.claim(1, "m1");

  expect(claim).toHaveBeenCalledWith(
    expect.objectContaining({ userId: "u1" }),
    "m1",
  );
  expect(discard).toHaveBeenCalledTimes(1);
  expect(() => output.take(1, image())).toThrow("ANSWER_TURN_CLOSED");
  expect(() => output.runId(1)).toThrow("ANSWER_TURN_CLOSED");
});

it("claims a turn without files and without a store", async () => {
  const { claim, files } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);
  await output.claim(1, "m1");
  expect(claim).not.toHaveBeenCalled();

  const bare = new PicaAcpAnswerOutput(undefined, job);
  bare.runId(2);
  await expect(bare.claim(2, "m2")).resolves.toBeUndefined();
});

it("does not lower the closed turn when an earlier one is claimed", async () => {
  const output = new PicaAcpAnswerOutput(undefined, job);

  await output.claim(3, "m3");
  await output.claim(2, "m2");

  expect(() => output.runId(3)).toThrow("ANSWER_TURN_CLOSED");
});

it("discards the unclaimed files of every turn", async () => {
  const { discard, files } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);
  output.take(1, image());
  output.runId(2);

  await output.discard();

  expect(discard).toHaveBeenCalledTimes(2);
});

it("discards without a store", async () => {
  const output = new PicaAcpAnswerOutput(undefined, job);
  output.runId(1);

  await expect(output.discard()).resolves.toBeUndefined();
});

it("stages tool images for an answer", async () => {
  const { files, removeStaged, stage } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);

  const staged = await output.stageImages(
    1,
    [
      { mimeType: "image/png", data: "aGk=" },
      { mimeType: "image/jpeg", data: "aGk=" },
    ],
    () => true,
  );

  expect(stage).toHaveBeenCalledTimes(2);
  expect(staged.attachments).toEqual([
    { id: "id-pica-bild-1.png" },
    { id: "id-pica-bild-2.jpg" },
  ]);

  await staged.rollback();
  expect(removeStaged).toHaveBeenCalledWith(expect.anything(), [
    "id-pica-bild-1.png",
    "id-pica-bild-2.jpg",
  ]);
});

it("needs a store that can remove staged files", async () => {
  await expect(
    new PicaAcpAnswerOutput(undefined, job).stageImages(1, [], () => true),
  ).rejects.toThrow("ANSWER_FILES_UNAVAILABLE");
  await expect(
    new PicaAcpAnswerOutput(filesOf(false).files, job).stageImages(
      1,
      [],
      () => true,
    ),
  ).rejects.toThrow("ANSWER_FILES_UNAVAILABLE");
});

it("rolls back when the turn ends before an image", async () => {
  const { files, removeStaged } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);

  await expect(
    output.stageImages(
      1,
      [{ mimeType: "image/png", data: "aGk=" }],
      () => false,
    ),
  ).rejects.toThrow("TURN_INACTIVE");
  expect(removeStaged).toHaveBeenCalledWith(expect.anything(), []);
});

it("rolls back when the turn ends after staging an image", async () => {
  const { files, removeStaged } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);
  const isCurrent = vi
    .fn<() => boolean>()
    .mockReturnValueOnce(true)
    .mockReturnValue(false);

  await expect(
    output.stageImages(1, [{ mimeType: "image/png", data: "aGk=" }], isCurrent),
  ).rejects.toThrow("TURN_INACTIVE");
  expect(removeStaged).toHaveBeenCalledWith(expect.anything(), [
    "id-pica-bild-1.png",
  ]);
});

it("refuses an image without content", async () => {
  const { files } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);

  await expect(
    output.stageImages(1, [{ mimeType: "image/png", data: "" }], () => true),
  ).rejects.toThrow("IMAGE_INVALID");
});

it("reports a failed rollback after a refused image", async () => {
  const { files, removeStaged } = filesOf();
  removeStaged.mockRejectedValue(new Error("stuck"));
  const output = new PicaAcpAnswerOutput(files, job);

  await expect(
    output.stageImages(1, [{ mimeType: "image/png", data: "" }], () => true),
  ).rejects.toThrow("stuck");
  await expect(output.settle(1)).rejects.toThrow("IMAGE_ROLLBACK_FAILED");
});

it("reports a failed explicit rollback", async () => {
  const { files, removeStaged } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);
  const staged = await output.stageImages(
    1,
    [{ mimeType: "image/png", data: "aGk=" }],
    () => true,
  );
  removeStaged.mockRejectedValue(new Error("stuck"));

  await expect(staged.rollback()).rejects.toThrow("stuck");
  await expect(output.settle(1)).rejects.toThrow("IMAGE_ROLLBACK_FAILED");
});

it("falls back to a generated name when a URI yields no segment", async () => {
  const { files, stage } = filesOf();
  const output = new PicaAcpAnswerOutput(files, job);
  const split = vi
    .spyOn(String.prototype, "split")
    .mockReturnValueOnce([])
    .mockReturnValueOnce([]);

  output.take(1, resource({ uri: "x://y/z", text: "t" }));
  split.mockRestore();
  await output.settle(1);

  expect(stage.mock.calls[0]?.[1].fileName).toBe("pica-datei-1.txt");
});
