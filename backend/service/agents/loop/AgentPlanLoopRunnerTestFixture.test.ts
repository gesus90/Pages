import { expect, it, vi } from "vitest";

import { initialLoopRun } from "./AgentPlanLoopRecord";
import {
  createHost,
  iterationOf,
  makeLoop,
  result,
  scriptIterations,
  startedRecord,
} from "./AgentPlanLoopRunnerTestFixture";

import type { LoopIterationOutcome } from "./AgentPlanLoopIterationRunner";
import type { IterationCall } from "./AgentPlanLoopRunnerTestFixture";

it("refuses an iteration the script does not know", async () => {
  const loop = makeLoop();
  const double = createHost(loop);
  const run = vi.fn<(target: IterationCall) => Promise<LoopIterationOutcome>>();
  scriptIterations(run, double, []);

  await expect(run({ loop, number: 1, host: double.host })).rejects.toThrow(
    "unexpected iteration",
  );
});

it("starts the scripted record of an untouched host", async () => {
  const loop = makeLoop();
  const double = createHost(loop);
  const run = vi.fn<(target: IterationCall) => Promise<LoopIterationOutcome>>();
  scriptIterations(run, double, [{ outcome: "succeeded" }]);

  await run({ loop, number: 1, host: double.host });

  expect(double.control.record).toBeDefined();
  expect(initialLoopRun(loop).iterations).toEqual([]);
});

it("keeps other iterations when a stack hands over", async () => {
  const loop = makeLoop();
  const double = createHost(loop, {
    record: startedRecord(loop, {
      iterations: [
        iterationOf(1, [result("a", { status: "succeeded" })]),
        iterationOf(2, [result("a", { status: "running" })]),
      ],
    }),
  });

  await double.host.triggerStack(loop.id, { number: 2, stackId: "a" });

  expect(double.control.record?.iterations[0]?.nodes[0]?.status).toBe(
    "succeeded",
  );
});
