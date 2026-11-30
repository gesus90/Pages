import { describe, expect, it } from "vitest";

import {
  MINUTE,
  PACE,
  START,
  claudeAt,
  claudeCard,
  everyProviderSnapshot,
  series,
  setup,
} from "./QuotaMeasurementTestFixture";

import type { QuotaAccount } from "@/definition/AgentQuota";

interface PacedWindows {
  readonly windows: readonly { readonly pace?: unknown }[];
}

describe("QuotaMeasurementService retention", () => {
  it("keeps an absent window briefly and drops it later", async () => {
    const { repository, service } = setup();
    await service.record(claudeAt(0, 10));
    const empty = (minutes: number): Parameters<typeof service.record>[0] => ({
      connectionId: "c",
      credentialRevision: "r",
      at: new Date(START + minutes * MINUTE).toISOString(),
      reading: { provider: "claude_code", windows: [] },
    });

    await service.record(empty(1));
    expect(Object.keys(repository.stored?.windows ?? {})).toEqual([
      "five_hour",
    ]);
    await service.record(empty(400));
    expect(repository.stored?.windows).toEqual({});
  });
});

describe("QuotaMeasurementService.addPace", () => {
  it("attaches pace to matching windows of every provider", async () => {
    const { repository, service } = setup();
    repository.measured.set("claude", { five_hour: series(10) });
    repository.measured.set("codex", { primary: series(10) });
    repository.measured.set("anti", {
      [JSON.stringify(["g", "five_hour"])]: series(50),
    });
    repository.measured.set("zai", { z: series(20) });
    const snapshot = everyProviderSnapshot();

    const result = await service.addPace(snapshot);

    expect(repository.requested[0]).toEqual(["claude", "codex", "anti", "zai"]);
    const [claude, codex, anti, zai, router] =
      result.accounts as QuotaAccount[];
    expect(claude).toMatchObject({ windows: [{ pace: PACE }] });
    expect(
      (codex as PacedWindows).windows.map((window) => window.pace),
    ).toEqual([PACE, undefined]);
    expect(anti).toMatchObject({ groups: [{ windows: [{ pace: PACE }] }] });
    expect((zai as PacedWindows).windows.map((window) => window.pace)).toEqual([
      PACE,
      undefined,
    ]);
    expect(router).toEqual(snapshot.accounts[4]);
  });

  it("leaves windows whose measurement differs", async () => {
    const { repository, service } = setup();
    repository.measured.set("claude", { five_hour: series(11) });
    const snapshot = claudeCard(10);

    const result = await service.addPace(snapshot);

    expect(result.accounts).toEqual(snapshot.accounts);
  });
});
