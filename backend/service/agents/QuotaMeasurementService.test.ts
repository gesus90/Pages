import { describe, expect, it } from "vitest";

import { MINUTE, START, claudeAt, setup } from "./QuotaMeasurementTestFixture";

describe("QuotaMeasurementService.record", () => {
  it("builds a series, a rate and a depletion forecast", async () => {
    const { repository, service } = setup();

    await service.record(claudeAt(0, 10));
    expect(repository.stored?.windows["five_hour"]?.pace.isNewWindow).toBe(
      false,
    );
    await service.record(claudeAt(10, 30));
    await service.record(claudeAt(20, 60));
    await service.record(claudeAt(30, 95));

    const window = repository.stored?.windows["five_hour"];
    expect(window?.points).toHaveLength(4);
    expect(window?.pace.rate).toBeGreaterThan(0);
    expect(window?.pace.wasDepleting).toBe(true);
    await service.record(claudeAt(31, 95));
    expect(repository.stored?.windows["five_hour"]?.pace.wasDepleting).toBe(
      true,
    );
  });

  it("measures no rate while the points span too short a time", async () => {
    const { repository, service } = setup();

    await service.record(claudeAt(0, 10));
    await service.record(claudeAt(1, 11));
    await service.record(claudeAt(2, 12));

    const window = repository.stored?.windows["five_hour"];
    expect(window?.points).toHaveLength(3);
    expect(window?.pace.rate).toBeNull();
  });

  it("starts anew after a reset, a new revision or a lower value", async () => {
    const { repository, service } = setup();
    await service.record(claudeAt(0, 50));

    await service.record(claudeAt(10, 5));

    const window = repository.stored?.windows["five_hour"];
    expect(window?.points).toHaveLength(1);
    expect(window?.pace.isNewWindow).toBe(true);
    await service.record(claudeAt(11, 6, "other"));
    expect(repository.stored?.windows["five_hour"]?.points).toHaveLength(1);
    expect(repository.stored?.windows["five_hour"]?.pace.isNewWindow).toBe(
      false,
    );
  });

  it("keeps the new-window state without a rate", async () => {
    const { repository, service } = setup();
    await service.record(claudeAt(0, 50));
    await service.record(claudeAt(10, 5));
    await service.record(claudeAt(11, 6));

    expect(repository.stored?.windows["five_hour"]?.pace.isNewWindow).toBe(
      true,
    );
  });

  it("skips windows outside their frame", async () => {
    const { repository, service } = setup();
    const late = claudeAt(400, 10);
    const early = {
      ...claudeAt(0, 10),
      reading: {
        provider: "claude_code" as const,
        windows: [
          {
            kind: "five_hour" as const,
            usedPercentage: 1,
            resetsAt: new Date(START + 900 * MINUTE).toISOString(),
          },
        ],
      },
    };

    await service.record(late);
    expect(repository.stored?.windows).toEqual({});
    await service.record(early);
    expect(repository.stored?.windows).toEqual({});
  });
});
