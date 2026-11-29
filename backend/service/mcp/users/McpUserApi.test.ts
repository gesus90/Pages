import { beforeEach, expect, it, vi } from "vitest";

import { PasswordHasher } from "@/backend/auth/PasswordHasher";
import { ServerCache } from "@/backend/cache/ServerCache";
import { Database } from "@/backend/database/Database";
import { ROLE } from "@/definition/Role";

import { McpUserApi } from "./McpUserApi";
import { McpUserSession } from "./McpUserSession";

import type { DatabaseTransaction } from "@/backend/database/Database";
import type { UserCredentials } from "@/backend/database/repositories/UserRepository";
import type { User } from "@/definition/User";
import type { McpUserCommand, McpUserMutation } from "./McpUserCommand";

const mocks = vi.hoisted(() => ({
  credentials: vi.fn(async (): Promise<unknown> => null),
  insert: vi.fn(async () => undefined),
  replay: vi.fn(async (): Promise<unknown> => null),
  record: vi.fn(async () => undefined),
  open: vi.fn(async (): Promise<unknown> => ({ marker: "session" })),
}));

vi.mock("@/backend/database/repositories/UserRepository", () => ({
  UserRepository: class {
    public findCredentialsByUsername = mocks.credentials;
  },
}));
vi.mock(
  "@/backend/database/repositories/AdministrationActivityRepository",
  () => ({
    AdministrationActivityRepository: class {
      public insert = mocks.insert;
    },
  }),
);
vi.mock(
  "@/backend/database/repositories/agents/AgentOperationKeyRepository",
  () => ({
    AgentOperationKeyRepository: class {},
  }),
);
vi.mock("@/backend/service/InterfaceOperationJournal", async (original) => ({
  ...(await original<object>()),
  replayInterfaceOperation: mocks.replay,
  recordInterfaceOperation: mocks.record,
}));
vi.mock("./McpUserSession", async (original) => ({
  ...(await original<object>()),
  McpUserSession: { open: mocks.open },
}));

const transaction: DatabaseTransaction = {
  execute: async () => undefined,
  query: async () => [],
};
const hasher = new PasswordHasher();
const actor: User = {
  id: "actor",
  username: "actor",
  displayName: "Actor",
  role: ROLE.ADMIN,
  isActive: true,
  mustChangePassword: false,
};

function fixture(): { api: McpUserApi; cache: ServerCache } {
  const database = Object.create(Database.prototype) as Database;
  vi.spyOn(database, "transaction").mockImplementation(async (work) =>
    work(transaction),
  );
  vi.spyOn(database, "readTransaction").mockImplementation(async (work) =>
    work(transaction),
  );
  const cache = ServerCache.disabled();
  const api = new McpUserApi({
    database,
    cache,
    hasher,
    devices: {
      authenticate: async () => ({
        apiVersion: "1",
        deviceId: "device",
        deviceName: "Laptop",
        pairedAt: 1,
        account: { displayName: "Actor", username: "actor" },
      }),
    },
  });
  return { api, cache };
}

function credentials(overrides: Partial<User> = {}): UserCredentials {
  return { passwordHash: "hash", user: { ...actor, ...overrides } };
}

const result = {
  id: "u1",
  targetType: "person",
  changed: true,
  affectedUserIds: ["u1"],
} as const;

function command(
  mutation: McpUserMutation,
  guard = vi.fn(),
): { command: McpUserCommand; guard: ReturnType<typeof vi.fn> } {
  return {
    guard,
    command: {
      operation: {
        name: "admin.users.create",
        operationId: "op",
        request: { a: 1 },
        guard,
      },
      apply: async () => mutation,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.credentials.mockResolvedValue(credentials());
  mocks.replay.mockResolvedValue(null);
});

it("authenticates an active account", async () => {
  const { api } = fixture();
  await expect(api.authenticate("Bearer t")).resolves.toMatchObject({
    id: "actor",
  });
});

it.each([
  null,
  credentials({ isActive: false }),
  credentials({ mustChangePassword: true }),
])("refuses a missing, inactive or unfinished account", async (found) => {
  mocks.credentials.mockResolvedValue(found);
  await expect(fixture().api.authenticate("Bearer t")).rejects.toMatchObject({
    code: "invalid_token",
  });
});

it("runs reads on a session of the actor", async () => {
  const { api } = fixture();
  await expect(api.read(actor, (session) => session)).resolves.toEqual({
    marker: "session",
  });
  expect(McpUserSession.open).toHaveBeenCalledWith(
    transaction,
    "actor",
    hasher,
  );
});

it("applies a change once, records it and invalidates the caches", async () => {
  const { api, cache } = fixture();
  const invalidate = vi.spyOn(cache, "invalidateUsers");
  const { command: change, guard } = command({ result });
  await expect(api.change(actor, change)).resolves.toEqual({
    result,
    replayed: false,
  });
  expect(guard).toHaveBeenCalledOnce();
  expect(mocks.insert).toHaveBeenCalledWith({
    actorId: "actor",
    operation: "admin.users.create",
    source: "mcp",
    result,
  });
  expect(mocks.record).toHaveBeenCalledOnce();
  expect(invalidate).toHaveBeenCalledOnce();
});

it("answers a created account with its temporary password once", async () => {
  const { api } = fixture();
  const user = { id: "u1", username: "ada" };
  const { command: change } = command({
    result,
    credential: { user, temporaryPassword: "tmp" },
  });
  await expect(api.change(actor, change)).resolves.toEqual({
    result,
    replayed: false,
    user,
    temporaryPassword: "tmp",
    temporaryPasswordStatus: "issued",
  });
  expect(mocks.record).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    { result, user },
  );
});

it("leaves everything alone when nothing changed", async () => {
  const { api, cache } = fixture();
  const invalidate = vi.spyOn(cache, "invalidateUsers");
  const { command: change } = command({
    result: { ...result, changed: false, affectedUserIds: [] },
  });
  await api.change(actor, change);
  expect(mocks.insert).not.toHaveBeenCalled();
  expect(invalidate).not.toHaveBeenCalled();
});

it("answers a repetition from the stored result", async () => {
  const { api, cache } = fixture();
  const invalidate = vi.spyOn(cache, "invalidateUsers");
  mocks.replay.mockResolvedValueOnce({ result });
  const apply = vi.fn();
  const repeated = {
    operation: command({ result }).command.operation,
    apply,
  };
  await expect(api.change(actor, repeated)).resolves.toEqual({
    result,
    replayed: true,
  });
  mocks.replay.mockResolvedValueOnce({
    result,
    user: { id: "u1", username: "ada" },
  });
  await expect(api.change(actor, repeated)).resolves.toEqual({
    result,
    replayed: true,
    user: { id: "u1", username: "ada" },
    temporaryPasswordStatus: "not_retrievable",
  });
  expect(apply).not.toHaveBeenCalled();
  expect(invalidate).not.toHaveBeenCalled();
});
