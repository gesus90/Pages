import { describe, expect, it, vi } from "vitest";

import { ChatAgentOperationService } from "./ChatAgentOperationService";

const handle = vi.hoisted(() => vi.fn());
vi.mock("./PageAgentOperationService", () => ({
  PageAgentOperationService: class {
    public handle = handle;
  },
}));

const identity = { userId: "u" } as unknown as never;

describe("ChatAgentOperationService", () => {
  it.each(["agents.clone", "agents.delete"])("retires %s", async (name) => {
    const service = new ChatAgentOperationService({} as unknown as never);
    await expect(service.handle(identity, name, {})).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
    expect(handle).not.toHaveBeenCalled();
  });

  it("delegates every other operation", async () => {
    handle.mockResolvedValue("answer");
    const service = new ChatAgentOperationService({} as unknown as never);
    await expect(service.handle(identity, "agents.list", 1)).resolves.toBe(
      "answer",
    );
    expect(handle).toHaveBeenCalledWith(identity, "agents.list", 1);
  });
});
