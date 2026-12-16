import { expect, it } from "vitest";

import { savedPlanStructure } from "./AgentPlanPreparation";
import {
  planScript,
  planStep,
  savedPlan,
} from "./recovery/AgentPlanRecoveryTestFixture";

it("shows the structure of a saved plan that was never prepared", () => {
  const plan = savedPlan({
    nodes: [
      { id: "start", type: "start", x: 0, y: 0 },
      planStep({ id: "agent" }),
      planScript({ id: "script", name: "Build" }),
      { id: "end", type: "end", x: 0, y: 0 },
    ],
    edges: [
      ["start", "agent"],
      ["agent", "script"],
      ["script", "end"],
    ].map(([from = "", to = ""]) => ({
      from,
      to,
      fromPort: "flow-out",
      toPort: "flow-in",
    })),
  });
  const structure = savedPlanStructure(plan, () => "Writer");
  expect(structure.flat().map((node) => [node.id, node.name])).toEqual([
    ["start", null],
    ["agent", "Writer"],
    ["script", "Build"],
    ["end", null],
  ]);
});
