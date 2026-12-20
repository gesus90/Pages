import { beforeEach, expect, it, vi } from "vitest";

import {
  AgentAccessDeniedError,
  AgentError,
} from "@/backend/error/AgentErrors";

import { CodexResetCreditService } from "./CodexResetCreditService";

import type { AgentConnectionRecord } from "@/backend/database/repositories/agent/AgentConnectionRows";

const viewFor = vi.hoisted(() => vi.fn());
vi.mock("./QuotaConnectionAccess", () => ({
  QuotaConnectionAccess: class {
    public viewFor = viewFor;
  },
}));

const KEY = "123e4567-e89b-12d3-a456-426614174000";
const OTHER_KEY = "123e4567-e89b-12d3-a456-426614174001";
const CONNECTION = { id: "c1" } as unknown as AgentConnectionRecord;
const ADMINISTRATOR = { isActive: true, isAdmin: true, mode: "admin" };
const MEMBER = { isActive: true, isAdmin: false, mode: "role" };

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(): {
  readonly service: CodexResetCreditService;
  readonly redeemCodexResetCredit: ReturnType<typeof vi.fn>;
  readonly refreshAnew: ReturnType<typeof vi.fn>;
} {
  const redeemCodexResetCredit = vi.fn(async () => "reset");
  const refreshAnew = vi.fn(async () => ({ status: "read" }));
  const service = new CodexResetCreditService({
    connections: {},
    authorization: {},
    groups: {},
    reader: { redeemCodexResetCredit },
    probe: { refreshAnew },
  } as unknown as never);
  return { service, redeemCodexResetCredit, refreshAnew };
}

function viewOf(actor: object, connections: object[] = [CONNECTION]): void {
  viewFor.mockResolvedValue({ viewer: { actor }, connections });
}

beforeEach(() => {
  viewFor.mockReset();
});

it("redeems once for an administrator and asks Codex anew afterwards", async () => {
  viewOf(ADMINISTRATOR);
  const { service, redeemCodexResetCredit, refreshAnew } = fixture();
  await expect(service.redeem("u", "c1", KEY)).resolves.toBe("reset");
  expect(viewFor).toHaveBeenCalledWith("u", "codex_cli", "c1");
  expect(redeemCodexResetCredit).toHaveBeenCalledExactlyOnceWith(
    CONNECTION,
    KEY,
    expect.any(AbortSignal),
  );
  expect(refreshAnew).toHaveBeenCalledExactlyOnceWith(CONNECTION);
});

it("refuses a key that is no UUID before any read", async () => {
  const { service, redeemCodexResetCredit } = fixture();
  await expect(service.redeem("u", "c1", "nope")).rejects.toEqual(
    new AgentError("codex_reset_key_invalid"),
  );
  expect(viewFor).not.toHaveBeenCalled();
  expect(redeemCodexResetCredit).not.toHaveBeenCalled();
});

it("refuses a person who is no administrator, has no view or has no connection", async () => {
  const { service, redeemCodexResetCredit } = fixture();
  viewOf(MEMBER);
  await expect(service.redeem("u", "c1", KEY)).rejects.toBeInstanceOf(
    AgentAccessDeniedError,
  );
  viewFor.mockResolvedValue(null);
  await expect(service.redeem("u", "c1", KEY)).rejects.toBeInstanceOf(
    AgentAccessDeniedError,
  );
  viewOf(ADMINISTRATOR, []);
  await expect(service.redeem("u", "c1", KEY)).rejects.toBeInstanceOf(
    AgentAccessDeniedError,
  );
  expect(redeemCodexResetCredit).not.toHaveBeenCalled();
});

it("shares the running redemption of the same attempt and refuses another", async () => {
  viewOf(ADMINISTRATOR);
  const { service, redeemCodexResetCredit } = fixture();
  const gate = deferred<string>();
  redeemCodexResetCredit.mockReturnValueOnce(gate.promise);
  const first = service.redeem("u", "c1", KEY);
  await vi.waitFor(() => expect(redeemCodexResetCredit).toHaveBeenCalled());
  const same = service.redeem("u", "c1", KEY);
  await expect(service.redeem("u", "c1", OTHER_KEY)).rejects.toEqual(
    new AgentError("check_in_progress"),
  );
  gate.resolve("noCredit");
  await expect(first).resolves.toBe("noCredit");
  await expect(same).resolves.toBe("noCredit");
  expect(redeemCodexResetCredit).toHaveBeenCalledTimes(1);
});

it("allows a new attempt after a failed one without asking Codex anew", async () => {
  viewOf(ADMINISTRATOR);
  const { service, redeemCodexResetCredit, refreshAnew } = fixture();
  redeemCodexResetCredit.mockRejectedValueOnce(
    new AgentError("cli_check_failed"),
  );
  await expect(service.redeem("u", "c1", KEY)).rejects.toEqual(
    new AgentError("cli_check_failed"),
  );
  expect(refreshAnew).not.toHaveBeenCalled();
  await expect(service.redeem("u", "c1", OTHER_KEY)).resolves.toBe("reset");
});
