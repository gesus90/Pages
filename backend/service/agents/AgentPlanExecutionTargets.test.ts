import { expect, it } from "vitest";

import { emptyAgentPlan } from "@/definition/AgentPlan";

import {
  hasRemotePlanTarget,
  planExecutionNodes,
  remotePlanWorkspaceIds,
} from "./AgentPlanExecutionTargets";
import { readPlanSnapshot } from "./AgentPlanSnapshot";

import type { AgentPlan } from "@/definition/AgentPlan";

const remote = (workspaceId: string): object => ({
  kind: "remote",
  workspaceId,
});

function planOf(nodes: readonly object[], target?: object): AgentPlan {
  return readPlanSnapshot({
    plan: {
      ...emptyAgentPlan(),
      id: "plan",
      nodes,
      edges: [],
      executionTarget: target,
    },
    steps: [],
  }).plan;
}

const nodes = [
  { id: "agent", type: "agent", executionTarget: remote("w1") },
  { id: "script", type: "script", disabled: false },
  { id: "off", type: "script", disabled: true },
  {
    id: "group",
    type: "group",
    steps: [{ id: "member", type: "agent", executionTarget: remote("w2") }],
  },
  {
    id: "loop",
    type: "loop",
    steps: [
      { id: "loop-agent", type: "agent", executionTarget: remote("w1") },
      { id: "loop-off", type: "script", disabled: true },
      { id: "loop-script", type: "script", disabled: false },
      {
        id: "loop-group",
        type: "group",
        steps: [{ id: "loop-member", type: "agent" }],
      },
    ],
  },
  { id: "end", type: "end" },
];

it("lists the executable nodes of agents, scripts, groups and loops", () => {
  expect(planExecutionNodes(planOf(nodes)).map((node) => node.id)).toEqual([
    "agent",
    "script",
    "member",
    "loop-agent",
    "loop-script",
    "loop-member",
  ]);
});

it("reports whether any executable node runs remotely", () => {
  expect(hasRemotePlanTarget(planOf(nodes))).toBe(true);
  expect(hasRemotePlanTarget(planOf([{ id: "a", type: "agent" }]))).toBe(false);
});

it("names each selected remote workspace once, including the inherited one", () => {
  expect(remotePlanWorkspaceIds(planOf(nodes))).toEqual(["w1", "w2"]);
  expect(
    remotePlanWorkspaceIds(planOf([{ id: "a", type: "agent" }], remote("w3"))),
  ).toEqual(["w3"]);
});
