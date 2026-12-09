import { randomUUID } from "node:crypto";

import { readTextColumn } from "@/backend/database/RowValue";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type {
  AdministrationActivity,
  AgentAdminChanged,
} from "@/definition/AgentAdministration";

/** Persists instance-wide administration activity without credentials or request bodies. */
export class AdministrationActivityRepository {
  private readonly database: Pick<DatabaseTransaction, "execute" | "query">;

  public constructor(database: Pick<DatabaseTransaction, "execute" | "query">) {
    this.database = database;
  }

  /** Records the public outcome beside its successful administration mutation. */
  public async insert(input: {
    readonly actorId: string;
    readonly operation: string;
    readonly source: AdministrationActivity["source"];
    readonly result: AgentAdminChanged;
  }): Promise<void> {
    await this.insertRecord({
      actorId: input.actorId,
      operation: input.operation,
      source: input.source,
      targetType: input.result.targetType,
      targetId: input.result.id,
      changes: input.result,
    });
  }

  /** Records an action whose target is no administration object, such as a plan run; the changes hold no credentials. */
  public async insertRecord(input: {
    readonly actorId: string;
    readonly operation: string;
    readonly source: AdministrationActivity["source"];
    readonly targetType: string;
    readonly targetId: string;
    readonly changes: object;
  }): Promise<void> {
    await this.database.execute(
      `
      INSERT INTO administration_activity (
          id,
          actor_id,
          operation,
          source,
          target_type,
          target_id,
          changes_json
      ) VALUES (
          $id,
          $actor_id,
          $operation,
          $source,
          $target_type,
          $target_id,
          $changes
      );
      `,
      {
        id: randomUUID(),
        actor_id: input.actorId,
        operation: input.operation,
        source: input.source,
        target_type: input.targetType,
        target_id: input.targetId,
        changes: JSON.stringify(input.changes),
      },
    );
  }

  /** Returns safe activity in stable chronological order; services authorize and page it. */
  public async findAll(): Promise<readonly AdministrationActivity[]> {
    const rows = await this.database.query(`
      SELECT
          id,
          actor_id,
          operation,
          source,
          target_type,
          target_id,
          changes_json,
          created_at
      FROM administration_activity
      ORDER BY created_at DESC, id;
    `);
    return rows.map((row) => {
      const source = readTextColumn(row, 3, "source");
      if (source !== "ui" && source !== "mcp" && source !== "ai")
        throw new Error("Invalid administration activity source.");
      return {
        id: readTextColumn(row, 0, "id"),
        actorId: readTextColumn(row, 1, "actor_id"),
        operation: readTextColumn(row, 2, "operation"),
        source,
        targetType: readTextColumn(row, 4, "target_type"),
        targetId: readTextColumn(row, 5, "target_id"),
        changes: readTextColumn(row, 6, "changes_json"),
        createdAt: readTextColumn(row, 7, "created_at"),
      };
    });
  }
}
