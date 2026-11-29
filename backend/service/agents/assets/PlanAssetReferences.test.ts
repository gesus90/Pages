import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentError } from "@/backend/error/AgentErrors";

import { PlanAssetReferences } from "./PlanAssetReferences";

vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logDiagnostic: vi.fn(),
}));

const input = { assetId: "a1", digest: "d1", runId: "r1", stepId: "s1" };

interface Services {
  readonly assets: { describe: Mock; open: Mock };
  readonly stream: Readable;
}

function services(digest = "d1"): Services {
  const stream = Readable.from([Buffer.from("x")]);
  const assets = {
    describe: vi.fn().mockResolvedValue({}),
    open: vi.fn().mockResolvedValue({
      record: { digest, fileName: "f.txt", mediaType: "text/plain", size: 1 },
      stream,
    }),
  };
  return { assets, stream };
}

function build(
  assets: Services["assets"],
  isDenied?: boolean,
): PlanAssetReferences {
  return new PlanAssetReferences(
    assets,
    Buffer.from("secret"),
    isDenied === undefined ? undefined : { isDenied },
  );
}

async function denied(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe("PlanAssetReferences", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("issues and redeems a reference", async () => {
    const { assets } = services();
    const references = build(assets);

    const reference = await references.issue("u1", input);
    const redeemed = await references.redeem(reference);

    expect(assets.describe).toHaveBeenCalledWith("u1", "a1");
    expect(assets.open).toHaveBeenCalledWith("u1", "a1");
    expect(redeemed).toMatchObject({
      assetId: "a1",
      fileName: "f.txt",
      mediaType: "text/plain",
      size: 1,
    });
  });

  it("refuses a changed file and closes its stream", async () => {
    const { assets, stream } = services("other");
    const references = build(assets);

    await denied(
      references.redeem(await references.issue("u1", input)),
      "plan_asset_changed",
    );
    expect(stream.destroyed).toBe(true);
  });

  it("maps a missing or failing file to a denied runner", async () => {
    const { assets } = services();
    const references = build(assets);
    const reference = await references.issue("u1", input);

    assets.open.mockRejectedValueOnce(new AgentError("plan_asset_missing"));
    await denied(references.redeem(reference), "plan_asset_runner_denied");
    assets.open.mockRejectedValueOnce(new Error("boom"));
    await denied(references.redeem(reference), "plan_asset_runner_denied");
    assets.open.mockRejectedValueOnce(new AgentError("plan_asset_unreadable"));
    await denied(references.redeem(reference), "plan_asset_unreadable");
  });

  it("refuses forged and malformed references", async () => {
    const { assets } = services();
    const references = build(assets);
    const reference = await references.issue("u1", input);
    const [payload = ""] = reference.split(".");
    const encode = (text: string): string =>
      Buffer.from(text).toString("base64url");
    const other = build(assets);
    const foreign = new PlanAssetReferences(assets, Buffer.from("x"));

    await denied(
      references.redeem(`${payload}.bad`),
      "plan_asset_runner_denied",
    );
    await denied(references.redeem("nodot"), "plan_asset_runner_denied");
    await denied(
      foreign.redeem(await other.issue("u1", input)),
      "plan_asset_runner_denied",
    );
    expect(assets.open).not.toHaveBeenCalled();
    // A correctly signed payload that is no JSON or no grant.
    for (const text of ["{nojson", "null", '{"assetId":"a"}', '"text"']) {
      const signed = await signedBy(references, encode(text));
      await denied(references.redeem(signed), "plan_asset_runner_denied");
    }
  });

  it("refuses an expired reference", async () => {
    vi.useFakeTimers();
    const { assets } = services();
    const references = build(assets);
    const reference = await references.issue("u1", input);

    vi.advanceTimersByTime(5 * 60_000 + 1);

    await denied(references.redeem(reference), "plan_asset_runner_denied");
  });

  it("refuses every reference of a denied runner", async () => {
    const { assets } = services();
    const references = build(assets, true);

    await denied(
      references.redeem(await references.issue("u1", input)),
      "plan_asset_runner_denied",
    );
  });
});

/** Signs an arbitrary payload with the private signer of the instance under test. */
async function signedBy(
  references: PlanAssetReferences,
  payload: string,
): Promise<string> {
  const sign = Reflect.get(references, "sign") as (text: string) => string;
  return `${payload}.${sign.call(references, payload)}`;
}
