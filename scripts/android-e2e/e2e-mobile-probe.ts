import { PICA_MOBILE_CAPABILITY } from "../../definition/PicaMobileProtocol";

import {
  ACCOUNT_EXPECTATIONS,
  PROBED_ACCOUNT_KEYS,
  SEEDED_FILES,
} from "./e2e-expectations";
import { MobileClient } from "./e2e-mobile-client";
import {
  E2E_ACCOUNTS,
  E2E_CONNECTIONS,
  E2E_PNG_BASE64,
} from "./seed/e2e-fixtures";

import type { E2eEndpoints } from "./e2e-instance-config";
import type { AccountExpectation, Visibility } from "./e2e-expectations";
import type { MobileSession } from "./e2e-mobile-client";
import type { ProbeStep } from "./e2e-report";
import type { E2eCredential } from "./e2e-run-directory";
import type { E2eAccountKey } from "./seed/e2e-fixtures";

/** What the probe may expect of the instance under test. */
export interface ProbeOptions {
  /**
   * Whether the instance runs the commit of the tool's own checkout. Only
   * then the quota cards (`usage.v1`) are required; an older commit may not
   * have them, and its quota check is skipped when it does not announce them.
   */
  readonly isCurrentCommit: boolean;
}

const HTTP_TIMEOUT_MS = 10_000;
const DAY_MS = 86_400_000;

/** Every extension of the tool's own checkout that does not depend on a provider. */
const REQUIRED_CAPABILITIES: readonly string[] = [
  PICA_MOBILE_CAPABILITY.DASHBOARD_V1,
  PICA_MOBILE_CAPABILITY.PLANS_V1,
  PICA_MOBILE_CAPABILITY.CHAT_V1,
  PICA_MOBILE_CAPABILITY.CONVERSATIONS_V1,
  PICA_MOBILE_CAPABILITY.CALENDAR_V1,
  PICA_MOBILE_CAPABILITY.NOTIFICATIONS_V1,
];

async function check(
  name: string,
  work: () => Promise<string>,
): Promise<ProbeStep> {
  try {
    return { name, isOk: true, detail: await work() };
  } catch (error: unknown) {
    return {
      name,
      isOk: false,
      detail: error instanceof Error ? error.message : "The check failed.",
    };
  }
}

function readNested(value: unknown, ...keys: readonly string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (typeof current !== "object" || current === null || !(key in current))
      return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}

function http(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
}

function expectStatus(response: Response, wanted: number): void {
  if (response.status !== wanted)
    throw new Error(
      `Expected HTTP ${String(wanted)}, got ${String(response.status)}.`,
    );
}

async function probeHttp(endpoints: E2eEndpoints): Promise<ProbeStep[]> {
  const unauthenticated = (
    name: string,
    url: string,
    method: string,
  ): Promise<ProbeStep> =>
    check(name, async () => {
      const response = await http(url, {
        method,
        body: method === "PUT" ? "x" : undefined,
      });
      expectStatus(response, 401);
      return `${method} without a token answers 401`;
    });
  return [
    await check("api-health", async () => {
      const response = await http(`${endpoints.api}/health`);
      expectStatus(response, 200);
      return `status ${JSON.stringify(await response.json())}`;
    }),
    await check("ingress-forwards-health", async () => {
      const response = await http(`${endpoints.ingress}/health`);
      expectStatus(response, 200);
      return "the entrance reaches the API";
    }),
    await check("ingress-serves-app-shell", async () => {
      const response = await http(`${endpoints.ingress}/`);
      expectStatus(response, 200);
      if (!(await response.text()).toLowerCase().includes("<html"))
        throw new Error("The entrance answered something that is no page.");
      return "the entrance serves the static app";
    }),
    await check("gateway-requires-upgrade", async () => {
      const response = await http(endpoints.mobileGateway);
      expectStatus(response, 426);
      return "a plain request to the Mobile port answers 426";
    }),
    await unauthenticated(
      "chat-upload-unauthenticated-through-ingress",
      `${endpoints.ingress}/pica-mobile/chat/attachments?session=none&name=a.txt`,
      "PUT",
    ),
    await unauthenticated(
      "conversation-upload-unauthenticated-through-ingress",
      `${endpoints.ingress}/pica-mobile/chat-page-api/files`,
      "POST",
    ),
    await unauthenticated(
      "chat-upload-unauthenticated-at-gateway",
      `${endpoints.mobileGateway}/pica-mobile/chat/attachments?session=none&name=a.txt`,
      "PUT",
    ),
  ];
}

function findings(text: string, visibility: Visibility): string[] {
  return [
    ...visibility.visible
      .filter((name) => !text.includes(name))
      .map((name) => `missing "${name}"`),
    ...visibility.hidden
      .filter((name) => text.includes(name))
      .map((name) => `shows "${name}" that must stay hidden`),
  ];
}

function requireVisibility(text: string, visibility: Visibility): string {
  const problems = findings(text, visibility);
  if (problems.length > 0) throw new Error(problems.join("; "));
  return `${String(visibility.visible.length)} visible, ${String(visibility.hidden.length)} hidden as expected`;
}

async function ask(
  client: MobileClient,
  type: string,
  payload: object,
  answerType: string,
): Promise<string> {
  const answer = await client.request(type, payload);
  if (answer.type !== answerType)
    throw new Error(
      `"${type}" answered "${answer.type}" instead of "${answerType}".`,
    );
  return JSON.stringify(answer.payload);
}

function dataSteps(
  client: MobileClient,
  session: MobileSession,
  context: {
    readonly expectation: AccountExpectation;
    readonly options: ProbeOptions;
  },
): Promise<ProbeStep>[] {
  const { expectation, options } = context;
  const hasUsage =
    options.isCurrentCommit ||
    session.capabilities.includes(PICA_MOBILE_CAPABILITY.USAGE_V1);
  const now = Date.now();
  const range = {
    from: new Date(now - DAY_MS).toISOString(),
    to: new Date(now + 6 * DAY_MS).toISOString(),
  };
  const read = (
    name: string,
    request: {
      readonly type: string;
      readonly payload: object;
      readonly answerType: string;
    },
    visibility: Visibility,
  ): Promise<ProbeStep> =>
    check(name, async () =>
      requireVisibility(
        await ask(client, request.type, request.payload, request.answerType),
        visibility,
      ),
    );
  return [
    read(
      "dashboard",
      { type: "dashboard_get", payload: {}, answerType: "dashboard" },
      expectation.projects,
    ),
    read(
      "plans",
      { type: "plans_sync", payload: { since: null }, answerType: "plans" },
      expectation.plans,
    ),
    hasUsage
      ? read(
          "quota-cards",
          { type: "usage_get", payload: {}, answerType: "usage" },
          expectation.usage,
        )
      : Promise.resolve({
          name: "quota-cards",
          isOk: true,
          detail: "skipped: this older commit does not announce usage.v1",
        }),
    read(
      "calendar",
      { type: "calendar_range", payload: range, answerType: "calendar" },
      expectation.calendar,
    ),
    read(
      "conversations",
      {
        type: "conversations_list",
        payload: {},
        answerType: "conversations",
      },
      expectation.conversations,
    ),
    check("chat-history", async () => {
      const text = await ask(client, "chat_sessions", {}, "chat_sessions");
      if (expectation.chatHistory === null) {
        const sessions = readNested(JSON.parse(text), "sessions");
        if (!Array.isArray(sessions) || sessions.length > 0)
          throw new Error("The account must have no Pica history.");
        return "no Pica history, as expected";
      }
      return requireVisibility(text, {
        visible: [expectation.chatHistory],
        hidden: [],
      });
    }),
  ];
}

async function authorized(
  url: string,
  session: MobileSession,
  init: RequestInit = {},
): Promise<Response> {
  return http(url, {
    ...init,
    headers: {
      ...init.headers,
      Authorization: `Bearer ${session.sessionToken}`,
    },
  });
}

async function probeFiles(
  endpoints: E2eEndpoints,
  session: MobileSession,
  client: MobileClient,
): Promise<ProbeStep[]> {
  const files = `${endpoints.ingress}/pica-mobile`;
  return [
    await check("chat-attachment-roundtrip-through-ingress", async () => {
      const view: unknown = JSON.parse(
        await ask(client, "chat_new", {}, "chat_view"),
      );
      const sessionId = readNested(view, "session", "id");
      if (typeof sessionId !== "string")
        throw new Error("chat_new returned no session.");
      const body = Buffer.from("probe-bytes-äöü");
      const put = await authorized(
        `${files}/chat/attachments?session=${encodeURIComponent(sessionId)}&name=probe.txt`,
        session,
        { method: "PUT", body },
      );
      expectStatus(put, 200);
      const created: unknown = await put.json();
      const attachmentId = readNested(created, "attachment", "id");
      if (typeof attachmentId !== "string")
        throw new Error("The upload returned no attachment.");
      const download = await authorized(
        `${files}/chat/attachments/${attachmentId}`,
        session,
      );
      expectStatus(download, 200);
      if (!Buffer.from(await download.arrayBuffer()).equals(body))
        throw new Error("The downloaded bytes differ from the uploaded ones.");
      expectStatus(
        await authorized(`${files}/chat/attachments/${attachmentId}`, session, {
          method: "DELETE",
        }),
        200,
      );
      // The probe leaves nothing behind, so a second probe sees the same data.
      await ask(client, "chat_delete", { sessionId }, "chat_deleted");
      return "upload, download and delete through the entrance";
    }),
  ];
}

async function probeSeededFiles(
  endpoints: E2eEndpoints,
  session: MobileSession,
): Promise<ProbeStep[]> {
  const files = `${endpoints.ingress}/pica-mobile`;
  return [
    await check("seeded-chat-file-through-ingress", async () => {
      const response = await authorized(
        `${files}/chat/attachments/${SEEDED_FILES.chatText.id}`,
        session,
      );
      expectStatus(response, 200);
      if (
        !Buffer.from(await response.arrayBuffer()).equals(
          SEEDED_FILES.chatText.bytes,
        )
      )
        throw new Error("The seeded chat file differs.");
      return "the seeded text file is served";
    }),
    await check("seeded-conversation-image-through-ingress", async () => {
      const response = await authorized(
        `${files}/chat/files/${SEEDED_FILES.conversationImage.id}`,
        session,
      );
      expectStatus(response, 200);
      if (
        !Buffer.from(await response.arrayBuffer()).equals(
          Buffer.from(E2E_PNG_BASE64, "base64"),
        )
      )
        throw new Error("The seeded picture differs.");
      return "the seeded picture is served";
    }),
  ];
}

async function probeAccount(
  endpoints: E2eEndpoints,
  account: {
    readonly key: Exclude<E2eAccountKey, "userChange">;
    readonly credential: E2eCredential;
  },
  options: ProbeOptions,
): Promise<ProbeStep[]> {
  const { key, credential } = account;
  const label = E2E_ACCOUNTS[key].username;
  let client: MobileClient;
  let session: MobileSession;
  try {
    client = await MobileClient.open(endpoints.mobileSocket);
    session = await client.signIn(credential.username, credential.password);
  } catch (error: unknown) {
    return [
      {
        name: `${label}:sign-in`,
        isOk: false,
        detail: error instanceof Error ? error.message : "Sign-in failed.",
      },
    ];
  }
  try {
    const required = options.isCurrentCommit
      ? [...REQUIRED_CAPABILITIES, PICA_MOBILE_CAPABILITY.USAGE_V1]
      : REQUIRED_CAPABILITIES;
    const missing = required.filter(
      (capability) => !session.capabilities.includes(capability),
    );
    const steps = [
      {
        name: "sign-in",
        isOk: missing.length === 0,
        detail:
          missing.length === 0
            ? `capabilities: ${session.capabilities.join(", ")}`
            : `missing capabilities: ${missing.join(", ")}`,
      },
      await check("ping", async () => {
        const answer = await client.request("ping", {});
        if (answer.type !== "pong")
          throw new Error(`Answered "${answer.type}".`);
        return "pong";
      }),
      ...(await Promise.all(
        dataSteps(client, session, {
          expectation: ACCOUNT_EXPECTATIONS[key],
          options,
        }),
      )),
      ...(await probeFiles(endpoints, session, client)),
      ...(key === "admin" ? await probeSeededFiles(endpoints, session) : []),
    ];
    return steps.map((step) => ({ ...step, name: `${label}:${step.name}` }));
  } finally {
    client.close();
  }
}

function credentialOf(
  credentials: readonly E2eCredential[],
  key: E2eAccountKey,
): E2eCredential | undefined {
  return credentials.find(
    (entry) => entry.username === E2E_ACCOUNTS[key].username,
  );
}

/**
 * Reads the OpenRouter card once as the administrator: the readings of
 * OpenRouter live in memory, so the card has key figures and the account
 * credit only after a query, which the quota simulation answers.
 */
async function probeOpenRouterReading(
  endpoints: E2eEndpoints,
  credential: E2eCredential | undefined,
): Promise<ProbeStep> {
  return check("e2e-admin:openrouter-reading", async () => {
    if (credential === undefined) throw new Error("No password stored.");
    const client = await MobileClient.open(endpoints.mobileSocket);
    try {
      await client.signIn(credential.username, credential.password);
      const text = await ask(
        client,
        "usage_refresh",
        { connectionId: E2E_CONNECTIONS.openRouter.id },
        "usage",
      );
      const account: unknown = readNested(JSON.parse(text), "accounts", "0");
      if (
        readNested(account, "openRouter", "key", "status") !== "reported" ||
        readNested(account, "openRouter", "credits", "status") !== "reported"
      )
        throw new Error("The simulated OpenRouter reading is missing.");
      return "key figures and account credit reported by the quota simulation";
    } finally {
      client.close();
    }
  });
}

/** The account with a password to change may not connect before it changed. */
async function probePasswordChange(
  endpoints: E2eEndpoints,
  credential: E2eCredential | undefined,
): Promise<ProbeStep> {
  return check("e2e-wechsel:password-change-required", async () => {
    if (credential === undefined) throw new Error("No password stored.");
    const client = await MobileClient.open(endpoints.mobileSocket);
    try {
      await client.signIn(credential.username, credential.password);
    } catch (error: unknown) {
      if (
        error instanceof Error &&
        error.message.includes("password_change_required")
      )
        return "sign-in refused until the password is changed in Pages";
      throw error;
    } finally {
      client.close();
    }
    throw new Error("The sign-in was accepted without a password change.");
  });
}

/**
 * Checks a running instance from the outside, the way the app reaches it.
 * @param endpoints - The addresses of the instance.
 * @param credentials - The test accounts with their passwords.
 * @param options - What the instance under test is expected to offer.
 * @returns One step per check: the HTTP routes through the entrance and at the
 * gateway, then for each account the WebSocket sign-in, the announced
 * extensions, every part of the seeded data and the file routes.
 * @remarks
 * The checks use only the public contract of the Mobile gateway. A step
 * fails when the answer is missing a seeded name or shows one that the
 * account must not see, so a wrong share is as visible as a missing part.
 */
export async function probeInstance(
  endpoints: E2eEndpoints,
  credentials: readonly E2eCredential[],
  options: ProbeOptions,
): Promise<readonly ProbeStep[]> {
  const steps = await probeHttp(endpoints);
  steps.push(
    await probeOpenRouterReading(endpoints, credentialOf(credentials, "admin")),
    await probePasswordChange(
      endpoints,
      credentialOf(credentials, "userChange"),
    ),
  );
  for (const key of PROBED_ACCOUNT_KEYS) {
    const credential = credentialOf(credentials, key);
    if (credential === undefined) {
      steps.push({
        name: `${E2E_ACCOUNTS[key].username}:credentials`,
        isOk: false,
        detail: "No password stored for the account.",
      });
      continue;
    }
    steps.push(
      ...(await probeAccount(endpoints, { key, credential }, options)),
    );
  }
  return steps;
}
