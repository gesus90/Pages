import { QuotaMeasurementRepository } from "@/backend/database/repositories/agent/QuotaMeasurementRepository";

import { QuotaMeasurementService } from "./QuotaMeasurementService";

import type {
  QuotaMeasurement,
  QuotaSeries,
} from "@/backend/database/repositories/agent/QuotaMeasurementRepository";
import type { QuotaSnapshot } from "@/definition/AgentQuota";

export const START = Date.parse("2026-01-01T00:00:00.000Z");
export const MINUTE = 60_000;
export const RESET = new Date(START + 300 * MINUTE).toISOString();

type Measure = (
  previous: QuotaMeasurement | null,
) => Omit<QuotaMeasurement, "observedAt">;

/** Stands in for the measurement repository and keeps the last measurement. */
export class FakeQuotaRepository {
  public stored: QuotaMeasurement | null = null;
  public readonly requested: string[][] = [];
  public readonly measured = new Map<string, Record<string, QuotaSeries>>();

  /** Applies the measurement to the stored one. */
  public update(
    connectionId: string,
    observedAt: number,
    measure: Measure,
  ): Promise<void> {
    this.stored = { observedAt, ...measure(this.stored) };
    return Promise.resolve();
  }

  /** Answers with the prepared measurements. */
  public read(
    ids: string[],
  ): Promise<Map<string, Record<string, QuotaSeries>>> {
    this.requested.push(ids);
    return Promise.resolve(this.measured);
  }
}

/** Creates the service over a fake repository. */
export function setup(): {
  readonly repository: FakeQuotaRepository;
  readonly service: QuotaMeasurementService;
} {
  const repository = new FakeQuotaRepository();
  const service = new QuotaMeasurementService(
    Object.assign(Object.create(QuotaMeasurementRepository.prototype), {
      update: repository.update.bind(repository),
      read: repository.read.bind(repository),
    }),
  );
  return { repository, service };
}

/** A Claude reading of one five-hour window at a minute after the start. */
export function claudeAt(
  minutes: number,
  used: number,
  revision = "r",
): Parameters<QuotaMeasurementService["record"]>[0] {
  return {
    connectionId: "c",
    credentialRevision: revision,
    at: new Date(START + minutes * MINUTE).toISOString(),
    reading: {
      provider: "claude_code",
      windows: [{ kind: "five_hour", usedPercentage: used, resetsAt: RESET }],
    },
  };
}

export const PACE = {
  measuredAt: START,
  rate: 0.5,
  isNewWindow: false,
  wasDepleting: false,
};

/** A stored series with the shared pace and no points. */
export function series(used: number): QuotaSeries {
  return {
    resetsAt: RESET,
    durationMinutes: 300,
    used,
    pace: PACE,
    points: [],
  };
}

const STATUS = { kind: "stored", at: null };

/** Builds a snapshot from plain account objects. */
export function snapshotOf(accounts: unknown[]): QuotaSnapshot {
  return JSON.parse(JSON.stringify({ accounts, readAt: "now" }));
}

/** One card of every provider that carries windows, plus cards without pace. */
export function everyProviderSnapshot(): QuotaSnapshot {
  return snapshotOf([
    {
      provider: "claude_code",
      connectionId: "claude",
      status: STATUS,
      windows: [{ kind: "five_hour", usedPercentage: 10, resetsAt: RESET }],
    },
    {
      provider: "codex_cli",
      connectionId: "codex",
      status: STATUS,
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
          durationMinutes: 300,
          resetsAt: RESET,
        },
      ],
    },
    {
      provider: "antigravity",
      connectionId: "anti",
      status: STATUS,
      groups: [
        {
          name: "g",
          windows: [
            { kind: "five_hour", remainingFraction: 0.5, resetsAt: RESET },
          ],
        },
      ],
    },
    {
      provider: "zai_coding_plan",
      connectionId: "zai",
      status: STATUS,
      windows: [
        {
          key: "z",
          measure: "tokens",
          length: { unit: "hours", count: 5 },
          usedPercent: 20,
          used: null,
          limit: null,
          remaining: null,
          resetsAt: RESET,
        },
        {
          key: "none",
          measure: "tokens",
          length: null,
          usedPercent: null,
          used: null,
          limit: null,
          remaining: null,
          resetsAt: null,
        },
      ],
    },
    { provider: "openrouter", connectionId: "router", status: STATUS },
    {
      provider: "claude_code",
      connectionId: "out",
      status: { kind: "signed_out" },
      windows: [],
    },
  ]);
}

/** A card whose only window reports the given used share. */
export function claudeCard(used: number): QuotaSnapshot {
  return snapshotOf([
    {
      provider: "claude_code",
      connectionId: "claude",
      status: STATUS,
      windows: [{ kind: "five_hour", usedPercentage: used, resetsAt: RESET }],
    },
  ]);
}
