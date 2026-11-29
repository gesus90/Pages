import { expect, it } from "vitest";

import {
  CHAT_MAXIMUM_ACTIONS,
  CHAT_MAXIMUM_MODEL_STEPS,
  CHAT_REQUEST_TIMEOUT_MS,
} from "./ChatExecutionLimits";

it("derives the model steps and the deadline from the action limit", () => {
  expect(CHAT_MAXIMUM_ACTIONS).toBe(256);
  expect(CHAT_MAXIMUM_MODEL_STEPS).toBe(CHAT_MAXIMUM_ACTIONS + 2);
  expect(CHAT_REQUEST_TIMEOUT_MS).toBe(5_400_000);
});
