import { expect, it, vi } from "vitest";

import { ChatFileProbe } from "./ChatFileProbe";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

async function* chunksOf(
  ...chunks: readonly Uint8Array[]
): AsyncGenerator<Uint8Array> {
  for (const chunk of chunks) yield chunk;
}

async function drain(
  probe: ChatFileProbe,
  ...chunks: readonly Uint8Array[]
): Promise<Uint8Array[]> {
  const passed: Uint8Array[] = [];
  for await (const chunk of probe.observe(chunksOf(...chunks)))
    passed.push(chunk);
  return passed;
}

it("passes bytes through and reports the facts of a small text", async () => {
  const probe = new ChatFileProbe();
  const first = Buffer.from("hello ");
  const second = Buffer.from("world\n");
  const passed = await drain(probe, first, second);
  const facts = probe.facts();

  expect(passed).toEqual([first, second]);
  expect(facts.size).toBe(12);
  expect(facts.head.toString()).toBe("hello world\n");
  expect(facts.tail.toString()).toBe("hello world\n");
  expect(facts.isText).toBe(true);
  expect(facts.markup?.toString()).toBe("hello world\n");
});

it("cuts the head to four kilobytes", async () => {
  const probe = new ChatFileProbe();
  await drain(probe, Buffer.alloc(3000, 97), Buffer.alloc(3000, 98));
  const facts = probe.facts();

  expect(facts.head.length).toBe(4096);
  expect(facts.size).toBe(6000);
});

it("drops the markup of a file above one mebibyte", async () => {
  const probe = new ChatFileProbe();
  await drain(probe, Buffer.alloc(1024 * 1024, 97), Buffer.from("a"));
  await drain(probe, Buffer.from("b"));

  expect(probe.facts().markup).toBeNull();
});

it("keeps only the last eight mebibytes as tail", async () => {
  const probe = new ChatFileProbe();
  const block = Buffer.alloc(4 * 1024 * 1024, 97);
  await drain(probe, block, block, block, Buffer.from("end"));
  const facts = probe.facts();

  expect(facts.tail.length).toBe(8 * 1024 * 1024);
  expect(facts.tail.subarray(-3).toString()).toBe("end");
});

it("recognizes binary control characters as no text", async () => {
  const probe = new ChatFileProbe();
  await drain(probe, Buffer.from([0x61, 0x00, 0x62]), Buffer.from("more"));

  expect(probe.facts().isText).toBe(false);
});

it("recognizes invalid UTF-8 as no text", async () => {
  const probe = new ChatFileProbe();
  await drain(probe, Buffer.from([0xff, 0xfe]));

  expect(probe.facts().isText).toBe(false);
});

it("recognizes an incomplete UTF-8 sequence at the end as no text", async () => {
  const probe = new ChatFileProbe();
  await drain(probe, Buffer.from([0xe2, 0x82]));

  expect(probe.facts().isText).toBe(false);
});
