import { describe, expect, it } from "vitest";

import { remoteAssetFile } from "./AgentAssetRemoteFile";

import type { AgentTicketAsset } from "@/definition/AgentTicketParameter";

const asset: AgentTicketAsset = { source: "wiki", id: "a", link: "/x/a" };
const original = { mimeType: "text/plain", size: 7, digest: "abc" };

describe("remoteAssetFile", () => {
  it("describes an unsupported file with its reason", () => {
    const file = remoteAssetFile("param", asset, {
      fileName: "a.bin",
      original,
      content: { type: "file", reason: "unsupported-model-content" },
    });
    expect(file).toMatchObject({
      outcome: "input",
      parameter: "param",
      name: "a.bin",
      type: "text/plain",
      size: 7,
      digest: "abc",
      representation: "original",
      modelContent: "unsupported-model-content",
      modelSize: undefined,
      isTruncated: undefined,
    });
  });

  it("measures an extracted text and keeps its truncation", () => {
    const file = remoteAssetFile("param", asset, {
      fileName: "a.pdf",
      original,
      content: {
        type: "text",
        text: "äö",
        representation: "text-extract",
        isTruncated: true,
      },
    });
    expect(file.modelSize).toBe(Buffer.byteLength(JSON.stringify("äö")));
    expect(file.isTruncated).toBe(true);
    expect(file.modelContent).toBeUndefined();
  });

  it("does not measure source text or images", () => {
    const text = remoteAssetFile("p", asset, {
      fileName: "a.txt",
      original,
      content: { type: "text", text: "x" },
    });
    expect(text.modelSize).toBeUndefined();
    expect(text.representation).toBe("source");
    const image = remoteAssetFile("p", asset, {
      fileName: "a.png",
      original,
      content: { type: "image", mimeType: "image/png", base64: "" },
    });
    expect(image.representation).toBe("model-image");
  });
});
