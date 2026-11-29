import { expect, it, vi } from "vitest";

const content = vi.hoisted(() => ({ picaTurnPrompt: vi.fn() }));

vi.mock("./PicaAcpContent", () => content);

import { PicaAcpPrompt } from "./PicaAcpPrompt";

import type { PicaTurnBrief } from "./PicaAcpContent";
import type { PicaAcpSelections } from "./PicaAcpSelections";
import type { PicaAcpMessage } from "./PicaAcpSteering";

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const message = doubleOf<PicaAcpMessage>({
  id: "m1",
  text: "hi",
  attachments: [],
});
const brief = doubleOf<PicaTurnBrief>({});

function selectionsOf(): {
  read: ReturnType<
    typeof vi.fn<() => Promise<{ blocks: string[]; items: string[] }>>
  >;
  select: ReturnType<typeof vi.fn<() => Promise<void>>>;
  selections: PicaAcpSelections;
} {
  const read = vi.fn(async () => ({ blocks: ["block"], items: ["item"] }));
  const select = vi.fn(async () => undefined);
  return {
    read,
    select,
    selections: doubleOf<PicaAcpSelections>({ read, select }),
  };
}

it("joins the turn prompt and the usage and builds the content", async () => {
  content.picaTurnPrompt.mockReturnValue("turn");
  const { read, select, selections } = selectionsOf();
  const prompt = new PicaAcpPrompt(selections, () => "usage");

  const created = prompt.create(message, brief);
  const blocks = await created.promptContent?.({ image: true });

  expect(created.prompt).toBe("turn\n\nusage");
  expect(content.picaTurnPrompt).toHaveBeenCalledWith(brief, "hi", []);
  expect(blocks).toEqual(["block"]);
  expect(read).toHaveBeenCalledWith(message, { image: true });
  expect(select).toHaveBeenCalledWith("m1", ["item"]);
});

it("turns images off for a model without image support", async () => {
  const { read, selections } = selectionsOf();
  const prompt = new PicaAcpPrompt(selections, () => "", false);

  prompt.negotiated({ audio: true, image: true });
  await prompt.read(message);

  expect(read).toHaveBeenCalledWith(message, { audio: true, image: false });
});

it("keeps the negotiated capabilities for later messages", async () => {
  const { read, selections } = selectionsOf();
  const prompt = new PicaAcpPrompt(selections, () => "", true);

  await prompt.read(message);
  prompt.negotiated({ image: true });
  await prompt.read(message);

  expect(read).toHaveBeenNthCalledWith(1, message, undefined);
  expect(read).toHaveBeenNthCalledWith(2, message, { image: true });
});
