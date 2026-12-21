import { expect, it } from "vitest";

import { CHAT_HEARTBEAT_MS } from "@/definition/ChatJob";

it("checks session health every fifteen minutes", () => {
  expect(CHAT_HEARTBEAT_MS).toBe(15 * 60_000);
});
