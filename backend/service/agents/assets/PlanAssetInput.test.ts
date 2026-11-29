import { describe, expect, it } from "vitest";

import {
  planAssetInput,
  planAssetLink,
  planAssetPromptText,
  planAssetReference,
} from "./PlanAssetInput";

import type { AgentPlanAssetFile } from "@/definition/AgentPlanAsset";

const file: AgentPlanAssetFile = {
  assetId: "asset-1",
  fileName: "photo.png",
  mediaType: "image/png",
  kind: "image",
  size: 12,
  digest: "abc",
};

describe("PlanAssetInput", () => {
  it("names the file by a stable link", () => {
    expect(planAssetLink("asset-1")).toBe("/agent-plan-assets/asset-1");
    expect(planAssetReference("asset-1")).toEqual({
      source: "plan",
      id: "asset-1",
      link: "/agent-plan-assets/asset-1",
    });
  });

  it("describes the file in the prompt", () => {
    expect(planAssetPromptText(file)).toBe(
      "photo.png (image, image/png, 12 bytes; the file is attached to this assignment)",
    );
    expect(planAssetPromptText({ ...file, kind: "other" })).toContain("(file,");
  });

  it("pins the digest in the handover", () => {
    expect(planAssetInput("param", file)).toEqual({
      parameter: "param",
      owner: "asset",
      originals: { "plan:asset-1": "abc" },
      ticket: {
        id: "asset-1",
        key: "photo.png",
        title: "photo.png",
        description: "",
        markdown: "",
        version: "abc",
        assets: [planAssetReference("asset-1")],
      },
    });
  });
});
