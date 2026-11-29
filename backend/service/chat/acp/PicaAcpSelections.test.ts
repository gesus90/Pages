import { expect, it, vi } from "vitest";

const content = vi.hoisted(() => ({ readPicaAttachments: vi.fn() }));

vi.mock("./PicaAcpContent", () => content);

import { PicaAcpSelections } from "./PicaAcpSelections";

import type { PicaAttachmentReader } from "./PicaAcpContent";
import type { PicaAcpMessage } from "./PicaAcpSteering";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const reader = doubleOf<PicaAttachmentReader>({ name: "default" });

function messageOf(overrides: Record<string, unknown> = {}): PicaAcpMessage {
  return doubleOf<PicaAcpMessage>({
    id: "m1",
    attachments: [],
    ...overrides,
  });
}

it("prepares the payload of a message once", async () => {
  content.readPicaAttachments.mockResolvedValue({ blocks: [], items: [] });
  const selections = new PicaAcpSelections(reader, vi.fn());
  const message = messageOf();

  const first = selections.read(message, { image: true });
  const second = selections.read(message, { image: false });

  expect(second).toBe(first);
  expect(content.readPicaAttachments).toHaveBeenCalledTimes(1);
  expect(content.readPicaAttachments).toHaveBeenCalledWith([], reader, {
    image: true,
  });
  await first;
});

it("prefers the reader of the message", async () => {
  const own = doubleOf<PicaAttachmentReader>({ name: "own" });
  const selections = new PicaAcpSelections(reader, vi.fn());

  await selections.read(messageOf({ id: "m2", attachmentReader: own }), null);

  expect(content.readPicaAttachments).toHaveBeenLastCalledWith([], own, null);
});

it("records a snapshot once and retries a failed write", async () => {
  const record = vi
    .fn()
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValue(undefined);
  const selections = new PicaAcpSelections(reader, record);

  await expect(selections.select("m1", [])).rejects.toThrow("down");
  await selections.select("m1", []);
  await selections.select("m1", []);

  expect(record).toHaveBeenCalledTimes(2);
  expect(record).toHaveBeenCalledWith({ messageId: "m1", items: [] });
});
