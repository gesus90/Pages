import { expect, it } from "vitest";

import { picaSelectionAdoption } from "./PicaSelectionAdoption";

import { AgentConnectionRepository } from "@/backend/database/repositories/AgentConnectionRepository";

it("adopts no selection for API connections", async () => {
  const connections: unknown = Object.create(
    AgentConnectionRepository.prototype,
  );
  if (!(connections instanceof AgentConnectionRepository))
    throw new Error("Missing repository prototype");
  await expect(
    picaSelectionAdoption(connections, null, []),
  ).resolves.toBeNull();
});
