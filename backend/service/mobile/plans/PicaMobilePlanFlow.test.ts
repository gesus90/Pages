import { describe, expect, it } from "vitest";

import { toPlanFlow, toSavedPlanFlow } from "./PicaMobilePlanFlow";

import type { AgentPlanActiveRun } from "@/backend/service/agents/AgentPlanActiveRuns";
import type { AgentPlanStructureNode } from "@/backend/service/agents/AgentPlanRunStructure";

function stub<T>(value: unknown): T {
  return value as T;
}

function node(
  id: string,
  overrides: Partial<AgentPlanStructureNode> = {},
): AgentPlanStructureNode {
  return {
    id,
    kind: "agent",
    number: null,
    name: null,
    isStep: true,
    ...overrides,
  };
}

function entry(
  parts: Record<string, unknown>,
  structure: readonly (readonly AgentPlanStructureNode[])[],
): AgentPlanActiveRun {
  return stub<AgentPlanActiveRun>({
    run: {
      id: "run",
      status: "running",
      startedAt: "2026-01-01T00:00:00.000Z",
      steps: [],
      ...parts,
    },
    stages: structure.map((nodes) =>
      nodes.filter((item) => item.isStep).map((item) => ({ id: item.id })),
    ),
    structure,
    canResume: false,
  });
}

describe("toPlanFlow", () => {
  it("maps a minimal run without revision, end, failure or stages", () => {
    const flow = toPlanFlow(entry({}, []));

    expect(flow).toMatchObject({
      startedAt: "2026-01-01T00:00:00.000Z",
      progress: { done: 0, total: 0 },
      stages: [],
    });
    expect(flow).not.toHaveProperty("revision");
    expect(flow).not.toHaveProperty("endedAt");
    expect(flow).not.toHaveProperty("error");
  });

  it("skips empty stages and keeps revision and end", () => {
    const active = {
      ...entry({ endedAt: "2026-01-02T00:00:00.000Z" }, [[], [node("a")]]),
      revision: 7,
    };
    const flow = toPlanFlow(active);

    expect(flow.revision).toBe(7);
    expect(flow.endedAt).toBe("2026-01-02T00:00:00.000Z");
    expect(flow.stages).toEqual([
      { id: "stage-a", nodes: [expect.objectContaining({ id: "a" })] },
    ]);
  });
});

describe("toPlanFlow nodes", () => {
  it("maps node names, numbers, states, passes and branches", () => {
    const flow = toPlanFlow(
      entry(
        {
          steps: [
            { id: "agent", name: "Result name", status: "succeeded" },
            {
              id: "again",
              name: "Again",
              status: "running",
              activation: 2,
            },
            {
              id: "first",
              name: "First",
              status: "running",
              activation: 1,
            },
            {
              id: "decide",
              name: "Hidden",
              status: "succeeded",
              branch: "true",
            },
            {
              id: "classify",
              name: "Hidden",
              status: "succeeded",
              branch: "other",
            },
            { id: "gone", name: "Gone", status: "skipped" },
          ],
        },
        [
          [node("start", { kind: "start", isStep: false, number: 1 })],
          [
            node("agent", { number: 2 }),
            node("again"),
            node("first", { name: "Named" }),
          ],
          [
            node("decide", { kind: "decision", isStep: false, name: "Check" }),
            node("classify", { kind: "decision", isStep: false }),
          ],
          [node("gone"), node("untouched")],
          [node("end", { kind: "end", isStep: false })],
        ],
      ),
    );
    const nodes = flow.stages.flatMap((stage) => stage.nodes);
    const byId = (id: string): unknown => nodes.find((item) => item.id === id);

    expect(byId("start")).toEqual({
      id: "start",
      kind: "start",
      number: 1,
      counted: false,
    });
    expect(byId("agent")).toMatchObject({
      name: "Result name",
      number: 2,
      status: "completed",
      counted: true,
    });
    expect(byId("again")).toMatchObject({ pass: 2 });
    expect(byId("first")).toMatchObject({ name: "Named" });
    expect(byId("first")).not.toHaveProperty("pass");
    expect(byId("decide")).toMatchObject({ name: "Check", branch: "true" });
    expect(byId("classify")).not.toHaveProperty("branch");
    expect(byId("classify")).not.toHaveProperty("name");
    expect(byId("gone")).toMatchObject({ status: "skipped", counted: false });
    expect(byId("untouched")).toEqual({
      id: "untouched",
      kind: "agent",
      counted: false,
    });
    expect(flow.progress).toEqual({ done: 1, total: 3 });
  });
});

describe("toPlanFlow failures and kinds", () => {
  it("maps the failure of the run with a shortened step name", () => {
    const withStep = toPlanFlow(
      entry(
        {
          status: "failed",
          steps: [
            {
              id: "a",
              name: "n".repeat(300),
              status: "failed",
              error: "step_failed",
            },
          ],
        },
        [[node("a")]],
      ),
    );
    const withoutStep = toPlanFlow(entry({ status: "failed" }, []));

    expect(withStep.error?.code).toBe("step_failed");
    expect(withStep.error?.step).toHaveLength(200);
    expect(withoutStep.error?.step).toBeNull();
  });

  it("maps every node kind of the structure", () => {
    const kinds = [
      "start",
      "end",
      "agent",
      "script",
      "git_closeout",
      "decision",
      "stack",
      "swarm",
      "jump",
      "signal",
    ] as const;
    const flow = toPlanFlow(
      entry(
        {},
        kinds.map((kind) => [node(kind, { kind, isStep: false })]),
      ),
    );

    expect(flow.stages.map((stage) => stage.nodes[0]?.kind)).toEqual([
      "start",
      "end",
      "agent",
      "script",
      "closeout",
      "decision",
      "stack",
      "swarm",
      "jump",
      "signal",
    ]);
  });
});

describe("toPlanFlow loops", () => {
  it("maps a loop with its count, completion, stages and iterations", () => {
    const inner = [
      node("m1", { name: "Member" }),
      node("m2", { kind: "decision", isStep: false }),
      node("m3"),
    ];
    const iterations = [
      {
        id: "i1",
        number: 1,
        status: "succeeded",
        nodes: [
          { id: "m2", name: "Decided", status: "succeeded" },
          { id: "m1", name: "Result", status: "succeeded" },
        ],
      },
      {
        id: "i2",
        number: 2,
        status: "running",
        nodes: [{ id: "m3", name: "Third", status: "running" }],
      },
    ];
    const flow = toPlanFlow(
      entry(
        {
          steps: [{ id: "loop", name: "Loop", status: "running" }],
          loops: [
            {
              id: "loop",
              count: { source: "while", effective: 5, mode: "fixed" },
              completion: "limit",
              iterations,
            },
          ],
        },
        [
          [
            node("loop", {
              kind: "loop",
              iteration: [[inner[0]], [inner[1], inner[2]]],
            }),
          ],
        ],
      ),
    );
    const loop = flow.stages[0]?.nodes[0]?.loop;

    expect(loop).toMatchObject({
      count: { limit: 5, mode: "while" },
      completion: "limit",
      iterationCount: 2,
    });
    expect(loop?.stages.map((stage) => stage.id)).toEqual([
      "stage-m1",
      "stage-m2",
    ]);
    expect(loop?.stages[0]?.nodes[0]).toMatchObject({ name: "Member" });
    expect(loop?.stages[1]?.nodes[0]).not.toHaveProperty("name");
    expect(loop?.stages[1]?.nodes[1]).toMatchObject({ name: "Third" });
    expect(loop?.iterations[0]?.nodes.map((item) => item.id)).toEqual([
      "m1",
      "m2",
    ]);
  });
});

describe("toPlanFlow loop records", () => {
  it("maps a loop without a record, a count or a completion", () => {
    const withoutRecord = toPlanFlow(
      entry({}, [[node("loop", { kind: "loop" })]]),
    );
    const withRecord = toPlanFlow(
      entry(
        {
          loops: [
            {
              id: "loop",
              count: { source: "fixed", effective: 3, mode: "fixed" },
              completion: null,
              iterations: [],
            },
          ],
        },
        [[node("loop", { kind: "loop" })]],
      ),
    );

    expect(withoutRecord.stages[0]?.nodes[0]?.loop).toEqual({
      stages: [],
      iterationCount: 0,
      iterations: [],
    });
    expect(withRecord.stages[0]?.nodes[0]?.loop).toEqual({
      count: { limit: 3, mode: "fixed" },
      stages: [],
      iterationCount: 0,
      iterations: [],
    });
  });

  it("keeps only the newest iterations", () => {
    const iterations = Array.from({ length: 120 }, (_, index) => ({
      id: `i${index}`,
      number: index + 1,
      status: "succeeded",
      nodes: [],
    }));
    const flow = toPlanFlow(
      entry(
        { loops: [{ id: "loop", count: null, completion: null, iterations }] },
        [[node("loop", { kind: "loop" })]],
      ),
    );
    const loop = flow.stages[0]?.nodes[0]?.loop;

    expect(loop?.iterationCount).toBe(120);
    expect(loop?.iterations).toHaveLength(100);
    expect(loop?.iterations[0]?.number).toBe(21);
  });
});

describe("toSavedPlanFlow", () => {
  it("lists the nodes of a saved plan without any state", () => {
    const stages = toSavedPlanFlow([
      [node("start", { kind: "start", number: 1, isStep: false })],
      [],
      [
        node("loop", {
          kind: "loop",
          number: 2,
          name: "Repeat",
          iteration: [[node("inner", { name: "Inner", isStep: false })], []],
        }),
        node("bare", { kind: "loop", isStep: false }),
      ],
    ]);

    expect(stages).toEqual([
      {
        id: "stage-start",
        nodes: [{ id: "start", kind: "start", number: 1, counted: false }],
      },
      {
        id: "stage-loop",
        nodes: [
          {
            id: "loop",
            kind: "loop",
            number: 2,
            name: "Repeat",
            counted: true,
            loop: {
              stages: [
                {
                  id: "stage-inner",
                  nodes: [
                    {
                      id: "inner",
                      kind: "agent",
                      name: "Inner",
                      counted: false,
                    },
                  ],
                },
              ],
              iterationCount: 0,
              iterations: [],
            },
          },
          {
            id: "bare",
            kind: "loop",
            counted: false,
            loop: { stages: [], iterationCount: 0, iterations: [] },
          },
        ],
      },
    ]);
  });
});
