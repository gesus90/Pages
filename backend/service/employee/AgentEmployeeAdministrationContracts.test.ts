import { expect, it } from "vitest";

import * as contracts from "./AgentEmployeeAdministrationContracts";

it("declares types only and exports no runtime value", () => {
  expect(Object.keys(contracts)).toEqual([]);
});
