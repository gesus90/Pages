import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { RunnerAssetUploads } from "./RunnerAssetUploads";

import type { Mock } from "vitest";
import type { RunnerAssetUploadChunk } from "./RunnerAssetUploads";
import type { AgentAsset } from "@/definition/PagesAgentWrites";

const asset: AgentAsset = {
  assetId: "a1",
  link: "/l",
  fileName: "out.txt",
  contentType: "text/plain",
  size: 3,
  expiresAt: null,
};

function sha(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function chunk(
  ticket: string,
  bytes: Buffer,
  offset: number,
  outcome: { readonly done: boolean; readonly digest: string },
): RunnerAssetUploadChunk {
  return { ticket, offset, base64: bytes.toString("base64"), ...outcome };
}

function createUploads(): {
  readonly uploads: RunnerAssetUploads;
  readonly publish: Mock<
    (ticket: string, bytes: Buffer) => Promise<AgentAsset>
  >;
} {
  const publish = vi.fn<(ticket: string, bytes: Buffer) => Promise<AgentAsset>>(
    () => Promise.resolve(asset),
  );
  return { uploads: new RunnerAssetUploads(publish), publish };
}

describe("RunnerAssetUploads names", () => {
  it("returns the registered name or a default", () => {
    const { uploads } = createUploads();
    uploads.register("at", "t1", "op", "report.txt");
    uploads.register("at", "t2", "op2");

    expect(uploads.fileName("at", "t1")).toBe("report.txt");
    expect(uploads.fileName("at", "t2")).toBe("output");
    expect(uploads.fileName("at", "unknown")).toBe("output");
  });
});

describe("RunnerAssetUploads.receive", () => {
  it("is unavailable without a publisher", async () => {
    const uploads = new RunnerAssetUploads();

    await expect(
      uploads.receive(
        "at",
        chunk("t", Buffer.from("a"), 0, { done: true, digest: "d" }),
      ),
    ).rejects.toMatchObject({ code: "plan_mcp_unavailable" });
  });

  it("assembles chunks and publishes the verified whole", async () => {
    const { uploads, publish } = createUploads();
    const whole = Buffer.from("abcdef");

    const first = await uploads.receive(
      "at",
      chunk("t", whole.subarray(0, 3), 0, { done: false, digest: sha(whole) }),
    );
    const second = await uploads.receive(
      "at",
      chunk("t", whole.subarray(3), 3, { done: true, digest: sha(whole) }),
    );

    expect(first).toEqual({ offset: 3 });
    expect(second).toBe(asset);
    expect(publish).toHaveBeenCalledWith("t", whole);
  });

  it.each([
    ["wrong offset", { offset: 5, base64: "YQ==" }],
    [
      "oversized chunk",
      { offset: 0, base64: Buffer.alloc(32769).toString("base64") },
    ],
    ["non-canonical encoding", { offset: 0, base64: "YQ" }],
  ])("rejects a %s", async (name, override) => {
    const { uploads } = createUploads();

    await expect(
      uploads.receive("at", {
        ticket: "t",
        done: false,
        digest: "d",
        ...override,
      }),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });

  it("rejects a digest mismatch and releases the reservation", async () => {
    const { uploads, publish } = createUploads();
    const bytes = Buffer.from("abc");

    await expect(
      uploads.receive(
        "at",
        chunk("t", bytes, 0, { done: true, digest: "bad" }),
      ),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
    await uploads.receive(
      "at",
      chunk("t", bytes, 0, { done: true, digest: sha(bytes) }),
    );

    expect(publish).toHaveBeenCalledOnce();
  });
});

describe("RunnerAssetUploads replay of one operation", () => {
  it("accepts a second ticket of the same operation", async () => {
    const { uploads, publish } = createUploads();
    const bytes = Buffer.from("abc");
    uploads.register("at", "t1", "op");
    uploads.register("at", "t2", "op");

    await uploads.receive(
      "at",
      chunk("t1", bytes, 0, { done: true, digest: sha(bytes) }),
    );
    await uploads.receive(
      "at",
      chunk("t2", bytes, 0, { done: true, digest: sha(bytes) }),
    );

    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("keeps a committed reservation when a replay fails its digest check", async () => {
    const { uploads, publish } = createUploads();
    const bytes = Buffer.from("abc");
    uploads.register("at", "t1", "op");
    uploads.register("at", "t2", "op");
    await uploads.receive(
      "at",
      chunk("t1", bytes, 0, { done: true, digest: sha(bytes) }),
    );

    await expect(
      uploads.receive(
        "at",
        chunk("t2", Buffer.from("x"), 0, { done: true, digest: sha(bytes) }),
      ),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
    expect(publish).toHaveBeenCalledOnce();
  });

  it("rejects a conflicting digest for the same operation", async () => {
    const { uploads } = createUploads();
    const bytes = Buffer.from("abc");
    uploads.register("at", "t1", "op");
    uploads.register("at", "t2", "op");
    await uploads.receive(
      "at",
      chunk("t1", bytes, 0, { done: true, digest: sha(bytes) }),
    );

    await expect(
      uploads.receive(
        "at",
        chunk("t2", Buffer.from("x"), 0, { done: true, digest: "other" }),
      ),
    ).rejects.toMatchObject({ code: "parameter_asset_conflict" });
  });
});

describe("RunnerAssetUploads quotas", () => {
  it("limits the number of outputs per attempt", async () => {
    const { uploads } = createUploads();
    const bytes = Buffer.from("a");
    for (let index = 0; index < 65; index += 1)
      uploads.register("at", `t${index}`, `op${index}`);
    for (let index = 0; index < 64; index += 1)
      await uploads.receive(
        "at",
        chunk(`t${index}`, bytes, 0, { done: false, digest: `d${index}` }),
      );

    await expect(
      uploads.receive(
        "at",
        chunk("t64", bytes, 0, { done: false, digest: "d64" }),
      ),
    ).rejects.toMatchObject({ code: "parameter_assets_too_large" });
  });

  it("limits in-flight memory per attempt", async () => {
    const { uploads } = createUploads();
    const big = Buffer.alloc(32768, 1);
    for (let index = 0; index < 320; index += 1)
      await uploads.receive(
        "at",
        chunk("t", big, index * 32768, { done: false, digest: "d" }),
      );

    await expect(
      uploads.receive(
        "at",
        chunk("t", big, 320 * 32768, { done: false, digest: "d" }),
      ),
    ).rejects.toMatchObject({ code: "parameter_assets_too_large" });
  });

  it("limits the total of other outputs", async () => {
    const { uploads } = createUploads();
    const big = Buffer.alloc(32768, 1);
    for (let index = 0; index < 160; index += 1)
      await uploads.receive(
        "at",
        chunk("a", big, index * 32768, { done: false, digest: "d" }),
      );
    for (let index = 0; index < 160; index += 1)
      await uploads.receive(
        "at",
        chunk("b", big, index * 32768, { done: false, digest: "d" }),
      );

    await expect(
      uploads.receive("at", chunk("c", big, 0, { done: false, digest: "d" })),
    ).rejects.toMatchObject({ code: "parameter_assets_too_large" });
  });

  it("limits concurrently open uploads across attempts", async () => {
    const { uploads } = createUploads();
    const bytes = Buffer.from("a");
    for (let index = 0; index < 64; index += 1)
      await uploads.receive(
        `at${index}`,
        chunk("t", bytes, 0, { done: false, digest: "d" }),
      );

    await expect(
      uploads.receive(
        "overflow",
        chunk("t", bytes, 0, { done: false, digest: "d" }),
      ),
    ).rejects.toMatchObject({ code: "parameter_assets_too_large" });
    await expect(
      uploads.receive(
        "at0",
        chunk("t", bytes, 1, { done: false, digest: "d" }),
      ),
    ).resolves.toEqual({ offset: 2 });
  });
});

describe("RunnerAssetUploads.close", () => {
  it("drops every record of the attempt only", async () => {
    const { uploads } = createUploads();
    const bytes = Buffer.from("a");
    uploads.register("at", "t", "op", "name.txt");
    uploads.register("other", "t", "op", "keep.txt");
    await uploads.receive(
      "at",
      chunk("t", bytes, 0, { done: false, digest: "d" }),
    );
    await uploads.receive(
      "other",
      chunk("t", bytes, 0, { done: false, digest: "d" }),
    );

    uploads.close("at");

    expect(uploads.fileName("at", "t")).toBe("output");
    expect(uploads.fileName("other", "t")).toBe("keep.txt");
    await expect(
      uploads.receive("at", chunk("t", bytes, 0, { done: false, digest: "d" })),
    ).resolves.toEqual({ offset: 1 });
    await expect(
      uploads.receive(
        "other",
        chunk("t", bytes, 0, { done: false, digest: "d" }),
      ),
    ).rejects.toMatchObject({ code: "parameter_asset_unavailable" });
  });
});
