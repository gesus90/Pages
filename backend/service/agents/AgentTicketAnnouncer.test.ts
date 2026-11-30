import { describe, expect, it, vi } from "vitest";

import type { Mock } from "vitest";

import { AgentTicketAnnouncer } from "./AgentTicketAnnouncer";

import type { AgentTicketPublisher } from "./AgentTicketAnnouncer";
import type { AgentTicketCompleted } from "./AgentTicketTransaction";

function setup(publisher: AgentTicketPublisher | null): {
  readonly announcer: AgentTicketAnnouncer;
  readonly invalidateWorkItems: Mock;
  readonly publish: Mock;
} {
  const invalidateWorkItems = vi.fn();
  const publish = vi.fn();
  const announcer = new AgentTicketAnnouncer({
    events: { publish } as unknown as never,
    cache: { invalidateWorkItems },
    publisher,
  });

  return { announcer, invalidateWorkItems, publish };
}

function completed(
  event: unknown,
  published: unknown,
): AgentTicketCompleted<unknown> {
  return {
    actor: { id: "u" },
    result: null,
    event,
    published,
  } as unknown as AgentTicketCompleted<unknown>;
}

describe("AgentTicketAnnouncer", () => {
  it("stays silent without an event", () => {
    const { announcer, invalidateWorkItems, publish } = setup(null);

    announcer.announce(completed(null, null));

    expect(invalidateWorkItems).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("publishes to GitHub and events", () => {
    const githubPublish = vi.fn(async () => {});
    const { announcer, invalidateWorkItems, publish } = setup({
      publish: githubPublish,
    });

    announcer.announce(completed({ type: "e" }, { id: "t" }));

    expect(invalidateWorkItems).toHaveBeenCalled();
    expect(githubPublish).toHaveBeenCalledWith({ id: "u" }, { id: "t" });
    expect(publish).toHaveBeenCalledWith({ type: "e" });
  });

  it("skips GitHub without a publisher or a published ticket", () => {
    const githubPublish = vi.fn(async () => {});
    setup(null).announcer.announce(completed({ type: "e" }, { id: "t" }));
    setup({ publish: githubPublish }).announcer.announce(
      completed({ type: "e" }, null),
    );

    expect(githubPublish).not.toHaveBeenCalled();
  });
});
