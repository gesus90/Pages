import { describe, expect, it } from "vitest";

import { SwarmStartError } from "./SwarmPorts";

describe("SwarmStartError", () => {
  it("carries the reason of the failed start", () => {
    const error = new SwarmStartError("acp_worker_limit");

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("SwarmStartError");
    expect(error.reason).toBe("acp_worker_limit");
    expect(error.message).toBe("Swarm helper not started: acp_worker_limit");
  });
});
