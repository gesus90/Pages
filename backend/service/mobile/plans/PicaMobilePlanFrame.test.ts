import { describe, expect, it } from "vitest";

import { PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH } from "@/definition/PicaMobileProtocol";

import { encodePlanWithinLimit } from "./PicaMobilePlanFrame";

import type { PicaMobilePlanPayload } from "@/definition/PicaMobileProtocol";

function stub<T>(value: unknown): T {
  return value as T;
}

function iteration(index: number, nodeCount: number): unknown {
  return {
    id: `i${index}`,
    number: index,
    status: "completed",
    nodes: Array.from({ length: nodeCount }, (_, node) => ({
      id: `n${node}`,
      status: "completed",
    })),
  };
}

/** A run whose flow holds one loop with `count` iterations of `nodeCount` nodes. */
function flowRun(
  count: number,
  nodeCount: number,
  extra: Record<string, unknown> = {},
): PicaMobilePlanPayload {
  const inner = {
    id: "inner",
    kind: "loop",
    counted: false,
    loop: {
      stages: [],
      iterationCount: 0,
      iterations: [],
    },
  };
  const plain = { id: "plain", kind: "agent", counted: false };
  const named = { id: "named", kind: "agent", counted: false, name: "n" };

  return stub<PicaMobilePlanPayload>({
    planId: "p",
    access: "ok",
    run: {
      name: "Run",
      stages: [],
      ...extra,
      flow: {
        stages: [
          {
            id: "stage",
            nodes: [
              plain,
              named,
              {
                id: "loop",
                kind: "loop",
                counted: false,
                loop: {
                  stages: [{ id: "inner-stage", nodes: [inner, plain, named] }],
                  iterationCount: count,
                  iterations: Array.from({ length: count }, (_, index) =>
                    iteration(index, nodeCount),
                  ),
                },
              },
            ],
          },
        ],
      },
    },
  });
}

function parse(frame: string | null): {
  payload: {
    run: {
      name: string;
      stages: { steps: { name: string }[] }[];
      flow: {
        stages: {
          nodes: { name?: string; loop?: { iterations: unknown[] } }[];
        }[];
      };
    };
  };
} {
  return JSON.parse(frame ?? "null");
}

function loopIterations(frame: string | null): number {
  const loop = parse(frame).payload.run.flow.stages[0]?.nodes[2]?.loop;

  return loop?.iterations.length ?? -1;
}

describe("encodePlanWithinLimit", () => {
  it("returns the frame when it fits", () => {
    const frame = encodePlanWithinLimit("r", {
      planId: "p",
      access: "ok",
      run: null,
    });

    expect(JSON.parse(frame ?? "null")).toMatchObject({
      requestId: "r",
      type: "plan",
    });
  });

  it("gives up on a gone plan or an empty run that is too long", () => {
    const huge = "x".repeat(PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH);

    expect(
      encodePlanWithinLimit("r", { planId: huge, access: "gone" }),
    ).toBeNull();
    expect(
      encodePlanWithinLimit("r", { planId: huge, access: "ok", run: null }),
    ).toBeNull();
  });

  it("shortens the names of a run without a flow", () => {
    const long = "x".repeat(100_000);
    const frame = encodePlanWithinLimit(
      "r",
      stub<PicaMobilePlanPayload>({
        planId: "p",
        access: "ok",
        run: {
          name: long,
          stages: [{ steps: [{ name: long }, { name: long }, { name: long }] }],
        },
      }),
    );
    const run = parse(frame).payload.run;

    expect(run.name).toHaveLength(200);
    expect(run.stages[0]?.steps[1]?.name).toHaveLength(200);
  });

  it("gives up on a run without a flow that stays too long", () => {
    expect(
      encodePlanWithinLimit(
        "r",
        stub<PicaMobilePlanPayload>({
          planId: "p",
          access: "ok",
          run: {
            name: "n",
            stages: [],
            id: "x".repeat(PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH),
          },
        }),
      ),
    ).toBeNull();
  });

  it("shortens names inside the flow", () => {
    const long = "x".repeat(150_000);
    const payload = flowRun(1, 1);
    const run = stub<{
      flow: { stages: { nodes: { name?: string }[] }[] };
    }>(payload.access === "ok" ? payload.run : null);
    const node = run.flow.stages[0]?.nodes[1];
    if (node) node.name = long;
    const second = run.flow.stages[0]?.nodes[0];
    if (second) second.name = long;

    const frame = encodePlanWithinLimit("r", payload);

    expect(
      parse(frame).payload.run.flow.stages[0]?.nodes[1]?.name,
    ).toHaveLength(200);
  });

  it.each([
    { count: 100, nodes: 150, kept: 20 },
    { count: 100, nodes: 600, kept: 5 },
    { count: 100, nodes: 3_000, kept: 1 },
    { count: 3, nodes: 9_000, kept: 0 },
  ])("keeps $kept iterations of a long loop", ({ count, nodes, kept }) => {
    const frame = encodePlanWithinLimit("r", flowRun(count, nodes));

    expect(loopIterations(frame)).toBe(kept);
  });

  it("gives up when even the shortest flow does not fit", () => {
    expect(
      encodePlanWithinLimit(
        "r",
        flowRun(1, 1, {
          id: "x".repeat(PICA_MOBILE_MAXIMUM_PLANS_FRAME_LENGTH),
        }),
      ),
    ).toBeNull();
  });
});
