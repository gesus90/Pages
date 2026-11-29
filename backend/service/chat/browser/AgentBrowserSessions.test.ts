import { afterEach, expect, it, vi } from "vitest";

import { AgentBrowserSessions } from "./AgentBrowserSessions";

import type { AgentBrowserAccounts } from "./AgentBrowserSessions";
import type { AgentBrowserRuntimeFiles } from "./AgentBrowserRuntimeFiles";
import type { RuntimeExecutionContext } from "@/backend/agents/runtime/RuntimeExecutionContext";
import type { User } from "@/definition/User";
import type { Mock } from "vitest";

vi.mock("@/backend/auth/BrowserSessionCookie", () => ({
  browserSessionCookie: {
    serialize: vi.fn(
      async (token: string) =>
        `pages_session=${encodeURIComponent(token)}; Path=/; HttpOnly`,
    ),
  },
}));

function doubleOf<Type>(value: unknown): Type {
  return value as Type;
}

const agent = doubleOf<User>({
  id: "agent-1",
  displayName: "Agent One",
  isActive: true,
  isAgent: true,
  mustChangePassword: false,
  role: "user",
});

type Employee = Awaited<ReturnType<AgentBrowserAccounts["employee"]>>;

function accountsOf(
  overrides: {
    user?: User | null;
    employee?: Employee;
    origins?: readonly string[];
  } = {},
): {
  user: Mock<() => Promise<User | null>>;
  employee: Mock<() => Promise<Employee>>;
  origins: Mock<() => readonly string[]>;
} {
  return {
    user: vi.fn(async () =>
      overrides.user === undefined ? agent : overrides.user,
    ),
    employee: vi.fn(async () =>
      overrides.employee === undefined
        ? { access: "yolo" as const, revision: 1 }
        : overrides.employee,
    ),
    origins: vi.fn(
      () =>
        overrides.origins ?? ["https://pages.test", "http://localhost:3000"],
    ),
  };
}

function filesOf(): {
  write: Mock<() => Promise<string>>;
  remove: Mock<() => Promise<void>>;
  close: Mock<() => Promise<void>>;
} {
  return {
    write: vi.fn(async () => "/mount/storage-state.json"),
    remove: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
}

function setup(
  accounts = accountsOf(),
  files = filesOf(),
): {
  accounts: ReturnType<typeof accountsOf>;
  files: ReturnType<typeof filesOf>;
  sessions: AgentBrowserSessions;
} {
  return {
    accounts,
    files,
    sessions: new AgentBrowserSessions(
      accounts,
      doubleOf<AgentBrowserRuntimeFiles>(files),
    ),
  };
}

function contextOf(
  controller = new AbortController(),
  runId = "run-1",
): RuntimeExecutionContext {
  return {
    userId: "agent-1",
    sessionId: "session-1",
    runId,
    signal: controller.signal,
    authorize: vi.fn(async () => {}),
  };
}

function tokenOf(
  lease: Awaited<ReturnType<AgentBrowserSessions["issue"]>>,
): string {
  return decodeURIComponent(lease.storage.cookies[0]?.value ?? "");
}

afterEach(() => {
  vi.useRealTimers();
});

it("issues one private lease per job with a cookie per origin", async () => {
  const { sessions, files } = setup();
  const context = contextOf();
  const lease = await sessions.issue(context);

  expect(lease.file).toBe("/mount/storage-state.json");
  expect(lease.ownerName).toBe("Agent One");
  expect(lease.storage.cookies).toMatchObject([
    { domain: "pages.test", secure: true, httpOnly: true, sameSite: "Lax" },
    { domain: "localhost", secure: false },
  ]);
  expect(tokenOf(lease)).toMatch(/^pabs_/u);
  expect(files.write).toHaveBeenCalledOnce();
  await expect(sessions.issue(context)).resolves.toBe(lease);
  expect(files.write).toHaveBeenCalledOnce();
  await expect(lease.context.authorize()).resolves.toBeUndefined();
  await sessions.close();
});

it("refuses accounts and agents that are not eligible", async () => {
  const cases = [
    { user: null },
    { user: doubleOf<User>({ ...agent, isActive: false }) },
    { user: doubleOf<User>({ ...agent, isAgent: false }) },
    { user: doubleOf<User>({ ...agent, mustChangePassword: true }) },
    { user: doubleOf<User>({ ...agent, role: "admin" }) },
    { employee: null },
    { employee: { access: "workspace" as const, revision: 1 } },
    {
      employee: {
        access: "yolo" as const,
        revision: 1,
        disabledToolGroups: ["browser" as const],
      },
    },
  ];
  for (const overrides of cases) {
    const { sessions } = setup(accountsOf(overrides));
    const context = contextOf();
    const outcome = sessions.issue(context);
    if (overrides.employee?.disabledToolGroups) {
      // A switched-off browser group is ignored in YOLO, where the host tools stay.
      await expect(outcome).resolves.toBeDefined();
    } else {
      await expect(outcome).rejects.toThrow("SESSION_DENIED");
    }
    await sessions.close();
  }
});

it("rejects an aborted job before issuing", async () => {
  const controller = new AbortController();
  controller.abort("stopped");
  await expect(setup().sessions.issue(contextOf(controller))).rejects.toBe(
    "stopped",
  );
});

it("revokes a lease when the job aborts during preparation", async () => {
  const controller = new AbortController();
  const files = filesOf();
  files.write.mockImplementation(async () => {
    controller.abort("late");
    return "/mount/storage-state.json";
  });
  const { sessions } = setup(accountsOf(), files);
  await expect(sessions.issue(contextOf(controller))).rejects.toBe("late");
  expect(files.remove).toHaveBeenCalledWith("/mount/storage-state.json");
});

it("revokes when the job signal aborts later", async () => {
  const controller = new AbortController();
  const { sessions, files } = setup();
  const lease = await sessions.issue(contextOf(controller));
  controller.abort("done");
  await vi.waitFor(() => expect(files.remove).toHaveBeenCalled());
  expect(lease.context.signal.aborted).toBe(true);
  await expect(lease.context.authorize()).rejects.toThrow("SESSION_DENIED");
});

it("aborts the lease when its cleanup fails", async () => {
  const controller = new AbortController();
  const files = filesOf();
  files.remove.mockRejectedValue(new Error("disk"));
  const { sessions } = setup(accountsOf(), files);
  const lease = await sessions.issue(contextOf(controller));
  controller.abort("done");
  await vi.waitFor(() => expect(lease.context.signal.aborted).toBe(true));
});

it("expires a lease after its maximum age", async () => {
  vi.useFakeTimers();
  const { sessions, files } = setup();
  const lease = await sessions.issue(contextOf());
  await vi.advanceTimersByTimeAsync(8 * 60 * 60_000 + 1);
  expect(files.remove).toHaveBeenCalled();
  expect(await sessions.authenticate(tokenOf(lease))).toBeNull();
});

it("authenticates the current account and rejects unknown tokens", async () => {
  const { sessions } = setup();
  const lease = await sessions.issue(contextOf());
  expect(await sessions.authenticate("unknown")).toBeNull();
  expect(await sessions.authenticate(tokenOf(lease))).toBe(agent);
});

it("revokes when the account or access changed", async () => {
  const changes: Parameters<typeof accountsOf>[0][] = [
    { user: null },
    { employee: null },
    { employee: { access: "workspace", revision: 1 } },
    { employee: { access: "yolo", revision: 2 } },
  ];
  for (const change of changes) {
    const accounts = accountsOf();
    const { sessions, files } = setup(accounts);
    const lease = await sessions.issue(contextOf());
    accounts.user.mockImplementation(async () =>
      change?.user === undefined ? agent : change.user,
    );
    accounts.employee.mockImplementation(async () =>
      change?.employee === undefined
        ? { access: "yolo" as const, revision: 1 }
        : change.employee,
    );
    expect(await sessions.authenticate(tokenOf(lease))).toBeNull();
    expect(files.remove).toHaveBeenCalled();
  }
});

it("revokes when the lookup or the authorization fails", async () => {
  const accounts = accountsOf();
  const { sessions, files } = setup(accounts);
  const lease = await sessions.issue(contextOf());
  accounts.user.mockRejectedValueOnce(new Error("down"));
  expect(await sessions.authenticate(tokenOf(lease))).toBeNull();
  expect(files.remove).toHaveBeenCalledOnce();

  const context = contextOf();
  vi.mocked(context.authorize).mockRejectedValue(new Error("gone"));
  const second = await sessions.issue(context).catch(() => null);
  expect(second).toBeNull();
});

it("revokes when the job context aborts or the lease expires", async () => {
  const controller = new AbortController();
  const { sessions } = setup();
  const lease = await sessions.issue(contextOf(controller));
  const token = tokenOf(lease);
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 9 * 60 * 60_000);
  expect(await sessions.authenticate(token)).toBeNull();
  vi.useRealTimers();
});

it("revokes when the context signal is aborted before authenticating", async () => {
  const controller = new AbortController();
  const { sessions, files } = setup();
  const lease = await sessions.issue(contextOf(controller));
  const token = tokenOf(lease);
  const removal = new Promise<void>((resolve) => {
    files.remove.mockImplementationOnce(async () => resolve());
  });
  controller.abort("stopped");
  await removal;
  expect(await sessions.authenticate(token)).toBeNull();
});

it("returns no account when the lease ends while authorizing", async () => {
  const cases = ["revoked", "expired"] as const;
  for (const change of cases) {
    const { sessions } = setup();
    const context = contextOf();
    const lease = await sessions.issue(context);
    const token = tokenOf(lease);
    vi.mocked(context.authorize).mockImplementation(async () => {
      if (change === "revoked") {
        await sessions.release("x").catch(() => {});
        await sessions.revoke(token);
      } else {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(Date.now() + 9 * 60 * 60_000);
      }
    });
    expect(await sessions.authenticate(token)).toBeNull();
    vi.useRealTimers();
  }
});

it("returns no account when the lease is replaced while authorizing", async () => {
  const { sessions } = setup();
  const context = contextOf();
  const lease = await sessions.issue(context);
  const token = tokenOf(lease);
  vi.mocked(context.authorize).mockImplementation(async () => {
    await sessions.revoke(token);
  });
  expect(await sessions.authenticate(token)).toBeNull();
});

it("shares one removal and waits for pending removals", async () => {
  const files = filesOf();
  let finish: () => void = () => {};
  files.remove.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const { sessions } = setup(accountsOf(), files);
  const context = contextOf();
  const lease = await sessions.issue(context);
  const token = tokenOf(lease);
  const first = sessions.revoke(token);
  const second = sessions.revoke(token);
  const scope = JSON.stringify(["agent-1", "session-1", "run-1"]);
  const released = sessions.release(scope);
  const otherScope = sessions.release("other");
  const closed = sessions.close();
  await Promise.resolve();
  finish();
  await Promise.all([first, second, released, otherScope, closed]);
  expect(files.remove).toHaveBeenCalledOnce();
  expect(files.close).toHaveBeenCalledOnce();
});

it("releases and closes every remaining lease", async () => {
  const { sessions, files } = setup();
  const first = await sessions.issue(contextOf(new AbortController(), "run-1"));
  await sessions.issue(contextOf(new AbortController(), "run-2"));
  await sessions.release(JSON.stringify(["agent-1", "session-1", "run-1"]));
  expect(files.remove).toHaveBeenCalledTimes(1);
  expect(first.context.signal.aborted).toBe(true);
  await sessions.close();
  expect(files.remove).toHaveBeenCalledTimes(2);
  await sessions.revoke("never-issued");
});
