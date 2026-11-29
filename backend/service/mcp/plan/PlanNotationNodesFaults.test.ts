import { describe, expect, it, vi } from "vitest";

import { PlanNotationNames } from "./PlanNotationNames";
import { readPlanNotationDocument } from "./PlanNotationParser";
import { PlanNotationReader } from "./PlanNotationReader";
import type * as Module1 from "@/backend/agents/AgentPlanInput";

const controls = vi.hoisted(() => ({
  bindingFailure: null as Error | null,
  nodeFailure: null as Error | null,
}));

vi.mock("@/backend/agents/AgentPlanInput", async (importOriginal) => {
  const original = await importOriginal<typeof Module1>();
  return {
    ...original,
    readPlanBinding: (input: unknown) => {
      if (controls.bindingFailure) throw controls.bindingFailure;
      return original.readPlanBinding(input);
    },
    readPlanNode: (input: unknown) => {
      if (controls.nodeFailure) throw controls.nodeFailure;
      return original.readPlanNode(input);
    },
  };
});

const AGENT = {
  id: "a1",
  name: "Coder",
  model: "gpt",
  reasoningEffort: null,
  provider: null,
  purposes: [],
  revision: 1,
  configuration: {
    markdown: "",
    parameters: [],
    directoryParameter: null,
    accessMode: "shared",
  },
  availability: { isUsable: true, reason: null, personalChoices: [] },
};

function read(
  notation: string,
  names: unknown = null,
): ReturnType<PlanNotationReader["read"]> {
  const sources = {
    agents: [AGENT],
    tasks: [],
    models: [{ id: "m1", name: "m1", model: "m1", provider: "p" }],
  };
  const catalog = {
    workspaces: [{ id: "ws1", name: "Main", kind: "local" }],
    sources,
    wikiPages: [],
  };
  return new PlanNotationReader({
    names: (names ?? new PlanNotationNames(catalog as never)) as never,
    sources: sources as never,
    previous: null,
    planTarget: { kind: "local" },
    findings: { issues: [] },
  }).read(readPlanNotationDocument(notation), "ws1");
}

describe("faults of the plan readers", () => {
  it("lets a fault of the binding reader through", () => {
    controls.bindingFailure = new TypeError("binding fault");
    expect(() =>
      read(`digraph { n [type=agent, agent=Coder, bind.goal="{}"] }`),
    ).toThrow("binding fault");
    controls.bindingFailure = null;
  });

  it("lets a fault of the node reader through", () => {
    controls.nodeFailure = new TypeError("node fault");
    expect(() => read(`digraph { n [type=start] }`)).toThrow("node fault");
    controls.nodeFailure = null;
  });

  it("keeps the configuration when the model cannot be found again", () => {
    const names = {
      model: () => ({ id: "ghost" }),
      findModel: () => undefined,
      agent: () => ({ id: "a1" }),
    };
    const build = read(
      `digraph { n [type=agent, agent=Coder, model=ghost] }`,
      names,
    );
    expect(build.plan.nodes[0]).toMatchObject({
      configuration: { model: "gpt" },
    });
  });
});

describe("rejected nodes", () => {
  it("reads the inputs of a node that was rejected only once", () => {
    const build = read(`digraph { n [type=script, in.a=1, bind.b="{}"] }`);
    expect(build.issues.map((issue) => issue.code)).toEqual(["plan_invalid"]);
  });
});
