import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RunnerContacts } from "./RunnerContacts";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RunnerContacts", () => {
  it("reports an unknown channel as lost without a last contact", () => {
    const contacts = new RunnerContacts();

    expect(contacts.isOnline("c1")).toBe(false);
    expect(contacts.contact("c1")).toEqual({
      state: "lost",
      lastContactAt: null,
    });
  });

  it("keeps a channel online inside the heartbeat window", () => {
    const contacts = new RunnerContacts();
    contacts.seen("c1");
    vi.advanceTimersByTime(44_000);

    expect(contacts.contact("c1")).toEqual({
      state: "connected",
      lastContactAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("loses the live window after the heartbeat deadline but keeps the last contact", () => {
    const contacts = new RunnerContacts();
    contacts.seen("c1");
    vi.advanceTimersByTime(45_000);

    expect(contacts.contact("c1").state).toBe("lost");
    expect(contacts.contact("c1").lastContactAt).toBe(
      "2026-01-01T00:00:00.000Z",
    );
  });

  it("ends the live window when a socket closes", () => {
    const contacts = new RunnerContacts();
    contacts.seen("c1");
    contacts.forget("c1");

    expect(contacts.isOnline("c1")).toBe(false);
    expect(contacts.contact("c1").lastContactAt).not.toBeNull();
  });
});
