import { beforeEach, describe, expect, it, vi } from "vitest";

import { logCaughtError, logEvent } from "@/backend/logging/Logger";

import { AgentSessionJournal } from "./AgentSessionJournal";
import { AgentSessionInbox, MAXIMUM_INSTRUCTION } from "./AgentSessionInbox";

import type { AgentSessionMessage } from "@/definition/AgentSessionJournal";
import type { AgentSessionStore } from "./AgentSessionStore";

vi.mock("@/backend/database/executor/DatabaseWorkContext", () => ({
  withBackgroundDatabaseWork: (name: string, work: () => Promise<void>) =>
    work(),
}));
vi.mock("@/backend/logging/Logger", () => ({
  logCaughtError: vi.fn(),
  logEvent: vi.fn(),
  withLogContext: (context: unknown, work: () => void) => work(),
}));

const TARGET = { attemptId: "attempt", instanceId: "instance", userId: "user" };

interface Doubles {
  readonly store: AgentSessionStore;
  readonly journal: AgentSessionJournal;
  readonly saved: AgentSessionMessage[];
  readonly updateMessage: ReturnType<
    typeof vi.fn<AgentSessionStore["updateMessage"]>
  >;
  readonly listMessages: ReturnType<
    typeof vi.fn<AgentSessionStore["listMessages"]>
  >;
  readonly append: ReturnType<typeof vi.fn<AgentSessionJournal["append"]>>;
}

function doubles(): Doubles {
  const saved: AgentSessionMessage[] = [];
  const updateMessage = vi
    .fn<AgentSessionStore["updateMessage"]>()
    .mockResolvedValue(true);
  const listMessages = vi
    .fn<AgentSessionStore["listMessages"]>()
    .mockImplementation((attemptId) =>
      Promise.resolve(
        saved.filter((message) => message.attemptId === attemptId),
      ),
    );
  const store: AgentSessionStore = {
    saveAttempt: vi.fn(),
    findAttempt: vi.fn(),
    appendEvents: vi.fn().mockResolvedValue([]),
    readEvents: vi.fn(),
    saveTurnUsage: vi.fn(),
    listRunUsage: vi.fn(),
    saveMessage: vi.fn((message: AgentSessionMessage) => {
      saved.push(message);
      return Promise.resolve();
    }),
    updateMessage,
    listMessages,
    markUncertainDeliveries: vi.fn().mockResolvedValue(3),
  };
  const journal = new AgentSessionJournal(store);
  const append = vi.spyOn(journal, "append").mockResolvedValue([]);
  return { store, journal, saved, updateMessage, listMessages, append };
}

function inboxOf(parts: Doubles): AgentSessionInbox {
  return new AgentSessionInbox(parts.store, parts.journal, () => "now");
}

async function settle(
  delivery: ReturnType<typeof vi.fn>,
  times = 1,
): Promise<void> {
  await vi.waitFor(() => {
    expect(delivery).toHaveBeenCalledTimes(times);
  });
}

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  vi.mocked(logCaughtError).mockClear();
});

describe("AgentSessionInbox.send", () => {
  it("stores the instruction, shows it and delivers it at once", async () => {
    const parts = doubles();
    const delivery = vi.fn().mockResolvedValue(undefined);

    const result = await inboxOf(parts).send(
      TARGET,
      { kind: "instruction", text: "do it", author: "Ada" },
      delivery,
    );
    await settle(delivery);

    expect(result.delivery).toBe("started");
    expect(result.message).toMatchObject({
      attemptId: "attempt",
      userId: "user",
      kind: "instruction",
      text: "do it",
      status: "queued",
      createdAt: "now",
      updatedAt: "now",
    });
    expect(parts.append).toHaveBeenCalledWith("attempt", [
      {
        turn: null,
        kind: "user_instruction",
        text: "Ada: do it",
        dedupeKey: `message:${result.message.id}`,
      },
    ]);
    expect(delivery).toHaveBeenCalledWith({
      ...result.message,
      status: "delivering",
    });
    await vi.waitFor(() => {
      expect(parts.updateMessage).toHaveBeenCalledWith(
        result.message.id,
        ["delivering"],
        "delivered",
      );
    });
  });

  it("shows a repair without an author and cuts long text", async () => {
    const parts = doubles();
    const inbox = inboxOf(parts);
    inbox.turnStarted("instance");

    const result = await inbox.send(
      TARGET,
      { kind: "repair", text: "r".repeat(MAXIMUM_INSTRUCTION + 5) },
      vi.fn(),
    );

    expect(result.message.text).toHaveLength(MAXIMUM_INSTRUCTION);
    expect(parts.append.mock.calls[0]?.[1][0]).toMatchObject({
      kind: "repair_instruction",
      text: result.message.text,
    });
  });

  it("uses the system clock by default", async () => {
    const parts = doubles();
    const inbox = new AgentSessionInbox(parts.store, parts.journal);
    inbox.turnStarted("instance");

    const result = await inbox.send(
      TARGET,
      { kind: "instruction", text: "x" },
      vi.fn(),
    );

    expect(result.message.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  });
});

describe("AgentSessionInbox.send queueing", () => {
  it("queues behind a running turn until it ended", async () => {
    const parts = doubles();
    const inbox = inboxOf(parts);
    const delivery = vi.fn().mockResolvedValue(undefined);
    inbox.turnStarted("instance");

    const result = await inbox.send(
      TARGET,
      { kind: "instruction", text: "later" },
      delivery,
    );
    expect(result.delivery).toBe("queued");
    expect(delivery).not.toHaveBeenCalled();

    inbox.turnEnded("instance");
    await settle(delivery);
  });

  it("queues behind a delivery loop and delivers every attempt in order", async () => {
    const parts = doubles();
    const inbox = inboxOf(parts);
    const order: string[] = [];
    let finishFirst: () => void = () => undefined;
    const first = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          order.push("first");
          finishFirst = resolve;
        }),
    );
    const second = vi.fn(() => {
      order.push("second");
      return Promise.resolve();
    });

    await inbox.send(TARGET, { kind: "instruction", text: "1" }, first);
    await vi.waitFor(() => {
      expect(first).toHaveBeenCalled();
    });
    const queued = await inbox.send(
      { ...TARGET, attemptId: "other" },
      { kind: "instruction", text: "2" },
      second,
    );
    finishFirst();
    await settle(second);

    expect(queued.delivery).toBe("queued");
    expect(order).toEqual(["first", "second"]);
  });

  it("skips stored messages that are no longer queued", async () => {
    const parts = doubles();
    const delivery = vi.fn().mockResolvedValue(undefined);
    parts.listMessages.mockResolvedValue([
      {
        id: "old",
        attemptId: "attempt",
        userId: "user",
        kind: "instruction",
        text: "done",
        status: "delivered",
        createdAt: "t",
        updatedAt: "t",
      },
    ]);

    await inboxOf(parts).send(
      TARGET,
      { kind: "instruction", text: "x" },
      delivery,
    );
    await vi.waitFor(() => {
      expect(parts.listMessages).toHaveBeenCalled();
    });
    await Promise.resolve();

    expect(delivery).not.toHaveBeenCalled();
  });
});

describe("AgentSessionInbox.send recovery", () => {
  it("stops delivering when a turn starts during the loop", async () => {
    const parts = doubles();
    const inbox = inboxOf(parts);
    const second = vi.fn().mockResolvedValue(undefined);
    let finishFirst: () => void = () => undefined;
    const first = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
    );

    await inbox.send(TARGET, { kind: "instruction", text: "1" }, first);
    await vi.waitFor(() => {
      expect(first).toHaveBeenCalled();
    });
    await inbox.send(
      { ...TARGET, attemptId: "other" },
      { kind: "instruction", text: "2" },
      second,
    );
    inbox.turnStarted("instance");
    finishFirst();
    await vi.waitFor(() => {
      expect(parts.updateMessage).toHaveBeenCalledWith(
        expect.any(String),
        ["delivering"],
        "delivered",
      );
    });
    await Promise.resolve();
    expect(second).not.toHaveBeenCalled();

    inbox.turnEnded("instance");
    await settle(second);
  });

  it("keeps instructions queued when the queue cannot be read, and retries on the next wake", async () => {
    const parts = doubles();
    const inbox = inboxOf(parts);
    const delivery = vi.fn().mockResolvedValue(undefined);
    parts.listMessages.mockRejectedValueOnce(new Error("database down"));

    await inbox.send(TARGET, { kind: "instruction", text: "x" }, delivery);
    await vi.waitFor(() => {
      expect(logEvent).toHaveBeenCalledWith(
        expect.objectContaining({ event: "agent.session.inbox.drain_failed" }),
      );
    });
    expect(delivery).not.toHaveBeenCalled();

    inbox.turnStarted("instance");
    inbox.turnEnded("instance");
    await settle(delivery);
  });
});

describe("AgentSessionInbox.turnEnded", () => {
  it("does nothing for a session without waiting instructions", () => {
    const parts = doubles();

    inboxOf(parts).turnEnded("nobody");

    expect(parts.listMessages).not.toHaveBeenCalled();
  });
});

describe("AgentSessionInbox.deliverNow", () => {
  it("delivers into the running turn and marks it delivered", async () => {
    const parts = doubles();
    const delivery = vi.fn().mockResolvedValue(undefined);

    const result = await inboxOf(parts).deliverNow(
      TARGET,
      { kind: "instruction", text: "now" },
      delivery,
    );

    expect(result.delivery).toBe("started");
    expect(
      parts.updateMessage.mock.calls.map(([, from, to]) => [from, to]),
    ).toEqual([
      [["queued"], "delivering"],
      [["delivering"], "delivered"],
    ]);
  });

  it("does not deliver a message another call claimed first", async () => {
    const parts = doubles();
    parts.updateMessage.mockResolvedValueOnce(false);
    const delivery = vi.fn();

    await inboxOf(parts).deliverNow(
      TARGET,
      { kind: "instruction", text: "x" },
      delivery,
    );

    expect(delivery).not.toHaveBeenCalled();
  });

  it("marks a failed write and shows the reason once", async () => {
    const parts = doubles();
    const failure = new Error("no input");

    const result = await inboxOf(parts).deliverNow(
      TARGET,
      { kind: "instruction", text: "x" },
      vi.fn().mockRejectedValue(failure),
    );

    expect(logCaughtError).toHaveBeenCalledWith("AgentSessionInbox", failure);
    expect(parts.updateMessage).toHaveBeenLastCalledWith(
      result.message.id,
      ["delivering"],
      "failed",
    );
    expect(parts.append).toHaveBeenLastCalledWith("attempt", [
      {
        turn: null,
        kind: "error",
        text: "instruction not delivered: no input",
        dedupeKey: `message:${result.message.id}:failed`,
      },
    ]);
  });

  it("names an unknown failure", async () => {
    const parts = doubles();

    await inboxOf(parts).deliverNow(
      TARGET,
      { kind: "instruction", text: "x" },
      vi.fn().mockRejectedValue("text"),
    );

    expect(parts.append).toHaveBeenLastCalledWith("attempt", [
      expect.objectContaining({
        text: "instruction not delivered: unknown",
      }),
    ]);
  });
});

describe("AgentSessionInbox.deliverNow settling", () => {
  it("reports a failure that could not be settled", async () => {
    const parts = doubles();
    const failure = new Error("store down");
    parts.updateMessage
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(failure);

    await inboxOf(parts).deliverNow(
      TARGET,
      { kind: "instruction", text: "x" },
      vi.fn().mockRejectedValue(new Error("write")),
    );

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "agent.session.inbox.state_not_saved",
        error: failure,
      }),
    );
  });

  it("reports a delivery whose state could not be saved", async () => {
    const parts = doubles();
    const failure = new Error("store down");
    parts.updateMessage
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(failure);

    await inboxOf(parts).deliverNow(
      TARGET,
      { kind: "instruction", text: "x" },
      vi.fn().mockResolvedValue(undefined),
    );

    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "agent.session.inbox.state_not_saved",
        error: failure,
      }),
    );
  });
});

describe("AgentSessionInbox.withdraw and recover", () => {
  it("withdraws only a waiting instruction", async () => {
    const parts = doubles();
    parts.updateMessage.mockResolvedValueOnce(false);

    expect(await inboxOf(parts).withdraw("m1")).toBe(false);
    expect(parts.updateMessage).toHaveBeenCalledWith(
      "m1",
      ["queued"],
      "cancelled",
    );
  });

  it("reports how many deliveries became uncertain", async () => {
    const parts = doubles();

    expect(await inboxOf(parts).recover()).toBe(3);
    expect(logEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "agent.session.inbox.recovered",
        metadata: { uncertainDeliveries: 3 },
      }),
    );
  });
});
