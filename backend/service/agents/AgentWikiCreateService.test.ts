import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentOperationError } from "@/backend/error/AgentOperationError";
import {
  WikiPageNotFoundError,
  WikiValidationError,
} from "@/backend/error/WikiErrors";

import { AgentWikiCreateService } from "./AgentWikiCreateService";

import type { AgentWikiCreateDependencies } from "./AgentWikiCreateService";
import type { User } from "@/definition/User";
import type { AgentWikiCreateInput } from "@/definition/PagesAgentWrites";

vi.mock("@/backend/logging/Logger", () => ({ logCaughtError: vi.fn() }));
const hoisted = vi.hoisted(() => ({
  create: vi.fn(),
  rollback: vi.fn(async () => {}),
  publish: vi.fn(),
}));

vi.mock("./AgentWikiCreateTransaction", () => ({
  AgentWikiCreateTransaction: class {
    public create = hoisted.create;
    public rollback = hoisted.rollback;
    public publish = hoisted.publish;
  },
}));

const { create, rollback, publish } = hoisted;
const actor = { id: "u" } as unknown as User;
const input = { operationId: "op" } as unknown as AgentWikiCreateInput;

function service(transaction: unknown): AgentWikiCreateService {
  return new AgentWikiCreateService({
    database: { transaction },
  } as unknown as AgentWikiCreateDependencies);
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

beforeEach(() => vi.clearAllMocks());

describe("AgentWikiCreateService", () => {
  it("returns the result and publishes after commit", async () => {
    create.mockResolvedValue({ pageId: "p" });
    const run = vi.fn(async (task: (tx: unknown) => Promise<unknown>) =>
      task("tx"),
    );
    expect(await service(run).create(actor, input)).toEqual({ pageId: "p" });
    expect(create).toHaveBeenCalledWith(actor, input, "tx");
    expect(publish).toHaveBeenCalled();
    expect(rollback).not.toHaveBeenCalled();
  });

  it("maps wiki errors and rolls back", async () => {
    const notFound = await failure(
      service(async () => {
        throw new WikiPageNotFoundError();
      }).create(actor, input),
    );
    expect(notFound).toMatchObject({ code: "NOT_FOUND" });
    const invalid = await failure(
      service(async () => {
        throw new WikiValidationError("INVALID_TITLE" as never);
      }).create(actor, input),
    );
    expect(invalid).toBeInstanceOf(AgentOperationError);
    expect(invalid).toMatchObject({ code: "INVALID_REQUEST" });
    expect(rollback).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();
  });

  it("rethrows other errors", async () => {
    const boom = new Error("boom");
    expect(
      await failure(
        service(async () => {
          throw boom;
        }).create(actor, input),
      ),
    ).toBe(boom);
  });
});
