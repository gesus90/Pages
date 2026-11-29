import { expect, it, vi } from "vitest";

import { ConversationDeliveryRepository } from "@/backend/database/repositories/conversation/ConversationDeliveryRepository";
import { logCaughtError } from "@/backend/logging/Logger";

import { ConversationReplyDeliveries } from "./ConversationReplyDeliveries";

import type { MockInstance } from "vitest";
import type { ConversationReplyJob } from "./ConversationReplyTypes";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));

function job(
  delivery?: ConversationReplyJob["delivery"],
): ConversationReplyJob {
  return {
    round: {
      originMessageId: "o1",
      conversation: {
        id: "c1",
        kind: "direct",
        name: "",
        lastActivityAt: "2026-01-01T00:00:00.000Z",
        isMuted: false,
        unreadCount: 0,
      },
      memberIds: ["u1", "a1"],
      person: {
        id: "u1",
        username: "ada",
        displayName: "Ada",
        role: "employee",
        isActive: true,
        mustChangePassword: false,
      },
    },
    agentId: "a1",
    trigger: "mention",
    triggerMessageId: "t1",
    reason: "reason",
    ...(delivery ? { delivery } : {}),
  };
}

type RecordDelivery = ConversationDeliveryRepository["record"];

function idleDatabase(): {
  readonly query: ReturnType<typeof vi.fn<() => Promise<never[]>>>;
  readonly execute: ReturnType<typeof vi.fn<() => Promise<undefined>>>;
} {
  return {
    query: vi.fn(async () => []),
    execute: vi.fn(async () => undefined),
  };
}

function setup(implementation?: RecordDelivery): {
  readonly deliveries: ConversationReplyDeliveries;
  readonly record: MockInstance<RecordDelivery>;
  readonly publish: ReturnType<typeof vi.fn>;
} {
  const repository = new ConversationDeliveryRepository(idleDatabase());
  const record = vi
    .spyOn(repository, "record")
    .mockImplementation(implementation ?? (async () => undefined));
  const publish = vi.fn();
  const deliveries = new ConversationReplyDeliveries({
    rounds: { deliveries: repository, setTargetState: vi.fn() },
    publisher: { publish },
    now: () => new Date("2026-02-03T04:05:06.000Z"),
  });
  return { deliveries, record, publish };
}

it("records nothing for a job without a delivery intent", async () => {
  const { deliveries, record, publish } = setup();

  await deliveries.record(job(), "started");

  expect(record).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it("records the state and announces the change", async () => {
  const { deliveries, record, publish } = setup();

  await deliveries.record(job("steer"), "injected");

  expect(record).toHaveBeenCalledWith(
    { originMessageId: "o1", agentId: "a1", triggerMessageId: "t1" },
    { state: "injected", updatedAt: "2026-02-03T04:05:06.000Z" },
  );
  expect(publish).toHaveBeenCalledWith({
    type: "conversation.changed",
    id: "c1",
  });
});

it("writes the states of one job one after the other", async () => {
  const order: string[] = [];
  const { deliveries } = setup(async (target, write) => {
    order.push(`start:${write.state}`);
    await Promise.resolve();
    order.push(`end:${write.state}`);
  });

  await Promise.all([
    deliveries.record(job("task"), "queued"),
    deliveries.record(job("task"), "started"),
  ]);

  expect(order).toEqual([
    "start:queued",
    "end:queued",
    "start:started",
    "end:started",
  ]);
});

it("logs a failed write and stays silent about it", async () => {
  const error = new Error("down");
  const { deliveries, publish } = setup(() => Promise.reject(error));

  await deliveries.record(job("task"), "failed");

  expect(logCaughtError).toHaveBeenCalledWith(
    "ConversationAgentReplies",
    error,
  );
  expect(publish).not.toHaveBeenCalled();
});

it("falls back to the clock when no time source is given", async () => {
  const repository = new ConversationDeliveryRepository(idleDatabase());
  const record = vi.spyOn(repository, "record").mockResolvedValue(undefined);
  const deliveries = new ConversationReplyDeliveries({
    rounds: { deliveries: repository, setTargetState: vi.fn() },
    publisher: { publish: vi.fn() },
  });

  await deliveries.record(job("task"), "started");

  expect(record).toHaveBeenCalledTimes(1);
});
