import { describe, expect, it } from "vitest";

import { AgentRunActivityRepository } from "@/backend/database/repositories/diagnosis/AgentRunActivityRepository";
import { AgentRunDiagnosisSettingsRepository } from "@/backend/database/repositories/diagnosis/AgentRunDiagnosisSettingsRepository";
import { AgentRunFailureRepository } from "@/backend/database/repositories/diagnosis/AgentRunFailureRepository";
import { AgentRunLogRepository } from "@/backend/database/repositories/diagnosis/AgentRunLogRepository";

import { AgentPlanRunTeamReader } from "./AgentPlanRunTeamReader";
import {
  createAgentRunDiagnosis,
  createAgentRunDiagnosisStores,
  UNNAMED_STARTERS,
} from "./AgentRunDiagnosisStores";
import { AgentRunDiagnosisService } from "./AgentRunDiagnosisService";

import type { Database } from "@/backend/database/Database";

const database = stub<Database>({});

describe("createAgentRunDiagnosisStores", () => {
  it("opens the four tables on the database", () => {
    const stores = createAgentRunDiagnosisStores(database);

    expect(stores.failures).toBeInstanceOf(AgentRunFailureRepository);
    expect(stores.logs).toBeInstanceOf(AgentRunLogRepository);
    expect(stores.activity).toBeInstanceOf(AgentRunActivityRepository);
    expect(stores.settings).toBeInstanceOf(AgentRunDiagnosisSettingsRepository);
  });
});

describe("UNNAMED_STARTERS", () => {
  it("names nobody", async () => {
    await expect(UNNAMED_STARTERS.displayName("u")).resolves.toBeNull();
  });
});

describe("createAgentRunDiagnosis", () => {
  const dependencies = { access: { summaries: () => Promise.resolve([]) } };

  it("builds only the reader without stores", () => {
    const result = createAgentRunDiagnosis(dependencies as never, {
      starters: UNNAMED_STARTERS,
      stores: undefined,
    });

    expect(result.reader).toBeInstanceOf(AgentPlanRunTeamReader);
    expect(result.service).toBeNull();
  });

  it("builds the diagnosis over the stores", () => {
    const result = createAgentRunDiagnosis(dependencies as never, {
      starters: UNNAMED_STARTERS,
      stores: createAgentRunDiagnosisStores(database),
    });

    expect(result.service).toBeInstanceOf(AgentRunDiagnosisService);
  });
});

function stub<Target>(value: unknown): Target {
  return value as Target;
}
