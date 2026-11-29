import { expect, it, vi } from "vitest";

import { McpCalendarApi } from "./McpCalendarApi";
import { McpCalendarContext } from "./McpCalendarContext";

import type { McpCalendarAccess } from "./McpCalendarApi";
import type { McpCalendarService } from "./McpCalendarContext";

/** Stands in for a value whose other members the test never reaches. */
function double<Target>(value: unknown): Target {
  return value as Target;
}

const calendar = double<McpCalendarService>({});

function createApi(options: {
  user: Record<string, unknown> | null;
  agent?: { access: string } | null;
}): { api: McpCalendarApi; find: ReturnType<typeof vi.fn> } {
  const find = vi.fn(async () => options.agent ?? null);
  const access = double<McpCalendarAccess>({
    devices: {
      authenticate: vi.fn(async () => ({ account: { username: "u" } })),
    },
    accounts: {
      findCredentialsByUsername: vi.fn(async () =>
        options.user === null ? null : { user: options.user },
      ),
    },
    agents: { find },
  });
  return { api: new McpCalendarApi(calendar, access), find };
}

const person = { id: "u1", isActive: true };

it("opens a writing context for a person", async () => {
  const { api, find } = createApi({ user: person });

  const context = await api.authenticate("Bearer x");

  expect(context).toBeInstanceOf(McpCalendarContext);
  expect(context.isReadOnly).toBe(false);
  expect(context.calendar).toBe(calendar);
  expect(find).not.toHaveBeenCalled();
});

it("rejects a missing or deactivated account", async () => {
  await expect(
    createApi({ user: null }).api.authenticate("Bearer x"),
  ).rejects.toMatchObject({ code: "invalid_token" });
  await expect(
    createApi({ user: { ...person, isActive: false } }).api.authenticate(
      "Bearer x",
    ),
  ).rejects.toMatchObject({ code: "invalid_token" });
});

it("treats an agent with read only access as a reader", async () => {
  const { api } = createApi({
    user: { ...person, isAgent: true },
    agent: { access: "read_only" },
  });

  expect((await api.authenticate("Bearer x")).isReadOnly).toBe(true);
});

it("treats an agent without stored access as a reader", async () => {
  const { api } = createApi({ user: { ...person, isAgent: true } });

  expect((await api.authenticate("Bearer x")).isReadOnly).toBe(true);
});

it("lets an agent with write access change the calendar", async () => {
  const { api } = createApi({
    user: { ...person, isAgent: true },
    agent: { access: "read_write" },
  });

  expect((await api.authenticate("Bearer x")).isReadOnly).toBe(false);
});
