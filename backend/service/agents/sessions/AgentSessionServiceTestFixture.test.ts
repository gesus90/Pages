import { beforeEach, describe, expect, it } from "vitest";

import {
  FakeRecorder,
  firstRecorder,
  lastRecorder,
} from "./AgentSessionServiceRecorderTestFixture";
import { dependenciesOf } from "./AgentSessionServiceTestFixture";

import type { AgentSessionAttemptRecord } from "./AgentSessionStore";

describe("session service test fixtures", () => {
  beforeEach(() => {
    FakeRecorder.created.length = 0;
  });

  it("refuses to look up a recorder nobody created", () => {
    expect(() => firstRecorder()).toThrow("no recorder");
    expect(() => lastRecorder()).toThrow("no recorder");
  });

  it("finds the first and the latest created recorder", () => {
    const attempt = { attemptId: "a" } as unknown as AgentSessionAttemptRecord;
    const first = new FakeRecorder({}, attempt);
    const latest = new FakeRecorder({}, attempt);

    expect(firstRecorder()).toBe(first);
    expect(lastRecorder()).toBe(latest);
  });

  it("stops a run into the stopping status", async () => {
    const stopped = await dependenciesOf().runs.stop("user", "run");

    expect(stopped.status).toBe("stopping");
  });

  it("hands out a journal subscription that can be released", async () => {
    const { follow } = dependenciesOf().journal;
    const release = await follow("attempt", 0, () => undefined);

    expect(release()).toBeUndefined();
  });
});
