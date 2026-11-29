import { describe, expect, it } from "vitest";

import { PicaMobileVoiceFeed } from "./PicaMobileVoiceFeed";

async function collect(feed: PicaMobileVoiceFeed): Promise<string[]> {
  const parts: string[] = [];

  for await (const chunk of feed) parts.push(Buffer.from(chunk).toString());

  return parts;
}

describe("PicaMobileVoiceFeed", () => {
  it("yields queued chunks in order and ends after the end call", async () => {
    const feed = new PicaMobileVoiceFeed();

    feed.push(Buffer.from("a"));
    feed.push(Buffer.from("b"));
    feed.end();
    feed.push(Buffer.from("late"));

    expect(await collect(feed)).toEqual(["a", "b"]);
  });

  it("wakes a waiting reader when a chunk arrives", async () => {
    const feed = new PicaMobileVoiceFeed();
    const reading = collect(feed);

    await Promise.resolve();
    feed.push(Buffer.from("x"));
    await Promise.resolve();
    feed.end();

    expect(await reading).toEqual(["x"]);
  });

  it("throws the failure and drops queued chunks", async () => {
    const feed = new PicaMobileVoiceFeed();

    feed.push(Buffer.from("a"));
    feed.fail(new Error("broken"));
    feed.push(Buffer.from("ignored"));

    await expect(collect(feed)).rejects.toThrow("broken");
  });

  it("fails a reader that is already waiting", async () => {
    const feed = new PicaMobileVoiceFeed();
    const reading = collect(feed);

    await Promise.resolve();
    feed.fail(new Error("cut"));

    await expect(reading).rejects.toThrow("cut");
  });
});
