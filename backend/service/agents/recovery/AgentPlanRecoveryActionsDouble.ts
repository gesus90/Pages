import { vi } from "vitest";

import type {
  AgentPlanRecoveryOption,
  AgentPlanRecoveryResult,
} from "@/definition/AgentPlanRecovery";
import type { AgentPlanRunJournal } from "../AgentPlanJournal";
import type { RecoveryRequest } from "./AgentPlanRecoveryActions";
import type { RecoveryFacts } from "./AgentPlanRecoveryPlanning";

type Decision = (request: RecoveryRequest) => Promise<AgentPlanRecoveryResult>;

/** The one controlled replacement of the execution boundary the service constructs. */
export const actionsDouble = {
  facts:
    vi.fn<
      (
        userId: string,
        runId: string,
        shouldCheckHistory?: boolean,
      ) => Promise<{ readonly facts: RecoveryFacts }>
    >(),
  availability:
    vi.fn<
      (userId: string, runId: string) => Promise<AgentPlanRecoveryOption>
    >(),
  stop: vi.fn<
    (
      userId: string,
      runId: string,
      journal?: AgentPlanRunJournal,
    ) => Promise<void>
  >(),
  restart: vi.fn<Decision>(),
  resume: vi.fn<Decision>(),
  release: vi.fn<Decision>(),
};

/** The class a test module installs in place of the execution boundary. */
export class MockedActions {
  public readonly facts = actionsDouble.facts;
  public readonly availability = actionsDouble.availability;
  public readonly stop = actionsDouble.stop;
  public readonly restart = actionsDouble.restart;
  public readonly resume = actionsDouble.resume;
  public readonly release = actionsDouble.release;
}
