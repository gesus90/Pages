import { vi } from "vitest";

import type { AgentSessionAttemptRecord } from "./AgentSessionStore";

/** A recorder double that keeps the attempt it was pointed at. */
export class FakeRecorder {
  public static readonly created: FakeRecorder[] = [];
  public current: AgentSessionAttemptRecord;
  public capabilities: unknown = null;
  public readonly bind = vi.fn((attempt: AgentSessionAttemptRecord) => {
    this.current = attempt;
  });
  public readonly revise = vi.fn((attempt: AgentSessionAttemptRecord) => {
    this.current = attempt;
  });
  public readonly note = vi.fn();
  public readonly settled = vi.fn(async () => undefined);

  public readonly dependencies: unknown;

  public constructor(
    dependencies: unknown,
    attempt: AgentSessionAttemptRecord,
  ) {
    this.dependencies = dependencies;
    this.current = attempt;
    FakeRecorder.created.push(this);
  }
}

/** The first recorder a test created. */
export function firstRecorder(): FakeRecorder {
  const recorder = FakeRecorder.created[0];
  if (!recorder) throw new Error("no recorder");
  return recorder;
}

/** The latest recorder a test created. */
export function lastRecorder(): FakeRecorder {
  const recorder = FakeRecorder.created.at(-1);
  if (!recorder) throw new Error("no recorder");
  return recorder;
}
