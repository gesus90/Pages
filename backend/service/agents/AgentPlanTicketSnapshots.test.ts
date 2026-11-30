import { describe, expect, it } from "vitest";

import {
  retainRemoteTicketSnapshots,
  retainTicketSnapshots,
} from "./AgentPlanTicketSnapshots";

/** Passes a partial test double where the unit expects a complete collaborator. */
function double(value: unknown): never {
  return value as never;
}

function prepared(inputs: object[]): never {
  return double({ parameters: { assetInputs: inputs, other: 1 } });
}

function input(overrides: object = {}): Record<string, unknown> {
  return {
    parameter: "p",
    ticket: { id: "t" },
    owner: "o",
    ...overrides,
  };
}

describe("retainTicketSnapshots", () => {
  it("returns the next parameters without previous ones", () => {
    const next = prepared([]);
    expect(retainTicketSnapshots(undefined, next)).toBe(next);
  });

  it("keeps the first snapshot of a matching input", () => {
    const pinned = input({ snapshots: [] });
    const result = retainTicketSnapshots(
      prepared([pinned]),
      prepared([input(), input({ parameter: "other" })]),
    );
    expect(result.parameters.assetInputs[0]).toBe(pinned);
    expect(result.parameters.assetInputs[1]).toMatchObject({
      parameter: "other",
    });
    expect(result.parameters).toMatchObject({ other: 1 });
  });

  it("ignores previous inputs without snapshots or with other identity", () => {
    const fresh = [
      input(),
      input({ ticket: { id: "x" } }),
      input({ owner: "z" }),
    ];
    const result = retainTicketSnapshots(
      prepared([input(), input({ snapshots: [], ticket: { id: "y" } })]),
      prepared(fresh),
    );
    expect(result.parameters.assetInputs).toEqual(fresh);
  });
});

describe("retainRemoteTicketSnapshots", () => {
  const owner = (type: string, id: string): object => ({
    owner: { type, id },
  });

  it("returns the next value without both sides", () => {
    const next = double({ tickets: {}, assets: [] });
    expect(retainRemoteTicketSnapshots(undefined, next)).toBe(next);
    expect(retainRemoteTicketSnapshots(next, undefined)).toBeUndefined();
  });

  it("keeps the first ticket copies", () => {
    const previous = double({
      tickets: { a: { assets: ["old"] } },
      assets: [
        { ...owner("ticket", "a"), name: "old" },
        { ...owner("ticket", "gone"), name: "gone" },
        { ...owner("wiki", "a"), name: "wiki-old" },
      ],
    });
    const next = double({
      tickets: { a: { title: "a", assets: ["new"] }, b: { title: "b" } },
      assets: [
        { ...owner("ticket", "a"), name: "new" },
        { ...owner("ticket", "b"), name: "b" },
        { ...owner("wiki", "a"), name: "wiki-new" },
      ],
    });
    const result = retainRemoteTicketSnapshots(previous, next) as never as {
      tickets: Record<string, object>;
      assets: { name: string }[];
    };
    expect(result.tickets.a).toEqual({ title: "a", assets: ["old"] });
    expect(result.tickets.b).toEqual({ title: "b" });
    expect(result.assets.map((asset) => asset.name)).toEqual([
      "b",
      "wiki-new",
      "old",
    ]);
  });
});
