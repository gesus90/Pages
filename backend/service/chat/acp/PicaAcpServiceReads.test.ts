import { describe, expect, it, vi } from "vitest";

import { PicaAcpService } from "./PicaAcpService";

import type { User } from "@/definition/User";

const JOB_ID = "11111111-1111-1111-1111-111111111111";

const SESSION = "alpha-bravo-carol-delta-echo";

type Fn = ReturnType<typeof vi.fn>;

interface Harness {
  readonly service: PicaAcpService;
  readonly dependencies: Record<
    "sessions" | "jobs" | "steers",
    Record<string, Fn>
  >;
}

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const actor = doubleOf<User>({ id: "user-1" });

function build(): Harness {
  const dependencies = {
    sessions: {
      require: vi.fn((...args: string[]) => Promise.resolve({ id: args[1] })),
    },
    jobs: {
      interruptRunning: vi.fn().mockResolvedValue(0),
      find: vi.fn().mockResolvedValue({ id: JOB_ID, sessionId: SESSION }),
      latest: vi.fn().mockResolvedValue({ id: "job-l", sessionId: SESSION }),
      recent: vi.fn().mockResolvedValue([{ id: "a" }, { id: "b" }]),
      events: vi.fn().mockResolvedValue([]),
      findByMessage: vi.fn().mockResolvedValue(null),
    },
    steers: {
      list: vi.fn().mockResolvedValue([]),
      selections: vi.fn().mockResolvedValue(["sel"]),
    },
  };
  const service = new PicaAcpService(
    doubleOf<ConstructorParameters<typeof PicaAcpService>[0]>(dependencies),
  );
  return { service, dependencies };
}

describe("PicaAcpService reads", () => {
  it("reads an update with the paged journal", async () => {
    const { service, dependencies } = build();
    const events = Array.from({ length: 201 }, (_, index) => ({
      sequence: index + 1,
    }));
    dependencies.jobs.events.mockResolvedValue(events);
    const update = await service.update(actor, {
      sessionId: SESSION,
      jobId: JOB_ID,
      after: 3,
    });
    expect(update?.events).toHaveLength(200);
    expect(update).toMatchObject({ cursor: 200, hasMore: true });
    expect(dependencies.jobs.find).toHaveBeenCalledWith("user-1", JOB_ID);
  });

  it("keeps the cursor for an empty page and uses the latest job", async () => {
    const { service, dependencies } = build();
    const update = await service.update(actor, { sessionId: SESSION });
    expect(update).toMatchObject({ cursor: 0, hasMore: false });
    expect(dependencies.jobs.latest).toHaveBeenCalledWith("user-1", SESSION);
  });

  it("returns null for a missing or foreign job and rejects a bad cursor", async () => {
    const { service, dependencies } = build();
    dependencies.jobs.latest.mockResolvedValueOnce(null);
    expect(await service.update(actor, { sessionId: SESSION })).toBeNull();
    dependencies.jobs.latest.mockResolvedValueOnce({
      id: "j",
      sessionId: "other",
    });
    expect(await service.update(actor, { sessionId: SESSION })).toBeNull();
    await expect(service.update(actor, "nothing")).rejects.toMatchObject({
      code: "invalidInput",
    });
    for (const after of ["x", 1.5, -1])
      await expect(
        service.update(actor, { sessionId: SESSION, after }),
      ).rejects.toMatchObject({ code: "invalidInput" });
    expect(
      await service.update(actor, { sessionId: SESSION, after: null }),
    ).not.toBeNull();
  });

  it("reads the journals oldest first", async () => {
    const { service, dependencies } = build();
    const journals = await service.journals(actor, SESSION, {
      jobs: 2,
      entries: 5,
    });
    expect(journals.map((entry) => entry.job)).toEqual([
      { id: "b" },
      { id: "a" },
    ]);
    expect(dependencies.jobs.events).toHaveBeenCalledWith("user-1", "b", {
      after: 0,
      limit: 5,
    });
  });

  it("finds the outcome of a message", async () => {
    const { service, dependencies } = build();
    expect(await service.outcome("user-1", SESSION, "m1")).toBeNull();
    dependencies.steers.list.mockResolvedValue([{ messageId: "m1" }]);
    expect(await service.outcome("user-1", SESSION, "m1")).toEqual({
      kind: "steer",
      steer: { messageId: "m1" },
    });
    dependencies.jobs.findByMessage.mockResolvedValueOnce({ id: "j" });
    expect(await service.outcome("user-1", SESSION, "m1")).toEqual({
      kind: "job",
      job: { job: { id: "j" }, messageId: "m1" },
    });
  });

  it("reads the activity", async () => {
    const { service } = build();
    expect(await service.activity("user-1", SESSION)).toEqual({
      job: { id: "job-l", sessionId: SESSION },
      steers: [],
      selections: ["sel"],
    });
  });
});
