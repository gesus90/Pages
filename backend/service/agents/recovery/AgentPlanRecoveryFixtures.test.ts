import { expect, it } from "vitest";

import {
  transaction,
  unreachableDatabase,
} from "./AgentPlanRecoveryActionsFixture";
import { unavailable } from "./AgentPlanRecoveryServiceTestFixture";

it("answers the unused transaction with nothing", async () => {
  await expect(transaction.execute("")).resolves.toBeUndefined();
  await expect(transaction.query("")).resolves.toEqual([]);
});

it("refuses every use of the unreachable database", async () => {
  const database = unreachableDatabase();

  await expect(database.query("")).rejects.toThrow("outside this test");
  await expect(unavailable()).rejects.toThrow("Outside this test");
});
