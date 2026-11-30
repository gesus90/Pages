import { describe, expect, it } from "vitest";

import { RESET, START, setup } from "./QuotaMeasurementTestFixture";

describe("QuotaMeasurementService.record providers", () => {
  it("measures codex windows and skips those without a frame", async () => {
    const { repository, service } = setup();

    await service.record({
      connectionId: "c",
      credentialRevision: null,
      at: new Date(START).toISOString(),
      reading: {
        provider: "codex_cli",
        windows: [
          {
            kind: "primary",
            usedPercent: 10,
            durationMinutes: 300,
            resetsAt: RESET,
          },
          {
            kind: "secondary",
            usedPercent: 10,
            durationMinutes: null,
            resetsAt: null,
          },
        ],
      },
    });

    expect(Object.keys(repository.stored?.windows ?? {})).toEqual(["primary"]);
  });

  it("measures antigravity groups and drops duplicate keys", async () => {
    const { repository, service } = setup();
    const window = {
      kind: "five_hour" as const,
      remainingFraction: 0.5,
      resetsAt: RESET,
    };
    const reading = (
      groups: string[],
    ): Parameters<typeof service.record>[0] => ({
      connectionId: "c",
      credentialRevision: null,
      at: new Date(START).toISOString(),
      reading: {
        provider: "antigravity" as const,
        groups: groups.map((name) => ({ name, windows: [window] })),
      },
    });

    await service.record(reading(["gemini", "claude"]));
    expect(Object.keys(repository.stored?.windows ?? {})).toHaveLength(2);
    expect(
      repository.stored?.windows[JSON.stringify(["gemini", "five_hour"])]?.used,
    ).toBe(50);
    await service.record(reading(["gemini", "gemini"]));
    expect(Object.keys(repository.stored?.windows ?? {})).toEqual([
      JSON.stringify(["claude", "five_hour"]),
    ]);
  });

  it("measures z.ai windows with usage only", async () => {
    const { repository, service } = setup();
    const base = {
      measure: "tokens" as const,
      used: null,
      limit: null,
      remaining: null,
      resetsAt: RESET,
    };

    await service.record({
      connectionId: "c",
      credentialRevision: null,
      at: new Date(START).toISOString(),
      reading: {
        provider: "zai_coding_plan",
        windows: [
          {
            ...base,
            key: "hours",
            length: { unit: "hours", count: 5 },
            usedPercent: 20,
          },
          { ...base, key: "none", length: null, usedPercent: null },
        ],
      },
    });

    expect(Object.keys(repository.stored?.windows ?? {})).toEqual(["hours"]);
  });
});
