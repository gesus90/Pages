import {
  ProjectAccessDeniedError,
  ProjectNotFoundError,
} from "@/backend/error/ProjectErrors";
import {
  WorkItemAccessDeniedError,
  WorkItemNotFoundError,
} from "@/backend/error/WorkItemErrors";
import {
  PICA_MOBILE_MAXIMUM_TICKET_CHILDREN,
  PICA_MOBILE_MAXIMUM_TICKET_DESCRIPTION_LENGTH,
} from "@/definition/PicaMobileTickets";

import { readCurrentSessionUser } from "../PicaMobileSessionUser";

import type { AuthService } from "@/backend/auth/AuthService";
import type { TaskService } from "@/backend/service/TaskService";
import type {
  PicaMobileTicket,
  PicaMobileTicketChildren,
  PicaMobileTicketPayload,
  PicaMobileTicketStatus,
} from "@/definition/PicaMobileTickets";
import type { WorkItemDetail } from "@/definition/Task";
import type { User } from "@/definition/User";
import type { PicaMobileSessionIdentity } from "../PicaMobileDashboardProvider";

/** The Pages services a ticket read goes through; the same ones the ticket view uses. */
export interface PicaMobileTicketsServices {
  readonly authService: Pick<AuthService, "getAuthenticatedUser">;
  readonly taskService: Pick<TaskService, "findSubtasks" | "getByKey">;
}

/**
 * The answer to a ticket read.
 * @remarks
 * `sessionEnded` means the session or the account no longer holds; the
 * connection ends as it does when its regular session check fails.
 */
export type PicaMobileTicketOutcome =
  | { readonly kind: "ready"; readonly payload: PicaMobileTicketPayload }
  | { readonly kind: "sessionEnded" };

/**
 * Reads tickets for `tickets.v1`.
 * @remarks
 * A connection without a provider does not announce `tickets.v1` and answers
 * `ticket_get` as unknown. Every call decides from the current rights of the
 * account behind the session, never from earlier answers.
 */
export interface PicaMobileTicketsProvider {
  /** Reads one ticket by its key; rejects only when Pages cannot decide right now. */
  readTicket(
    session: PicaMobileSessionIdentity,
    key: string,
  ): Promise<PicaMobileTicketOutcome>;
}

const GONE: PicaMobileTicketPayload = { access: "gone" };

/** Whether an error of the ticket read means the ticket is missing or hidden from the account. */
function isHiddenTicket(error: unknown): boolean {
  return (
    error instanceof WorkItemNotFoundError ||
    error instanceof WorkItemAccessDeniedError ||
    error instanceof ProjectNotFoundError ||
    error instanceof ProjectAccessDeniedError
  );
}

/**
 * Shortens a description to its limit in UTF-16 code units, the unit the app
 * counts in, without cutting a surrogate pair in half.
 */
function toDescription(text: string): PicaMobileTicket["description"] {
  if (text.length <= PICA_MOBILE_MAXIMUM_TICKET_DESCRIPTION_LENGTH) {
    return { text, truncated: false };
  }

  const cut = text.slice(0, PICA_MOBILE_MAXIMUM_TICKET_DESCRIPTION_LENGTH);
  const last = cut.charCodeAt(cut.length - 1);
  const isBroken = last >= 0xd800 && last <= 0xdbff;

  return { text: isBroken ? cut.slice(0, -1) : cut, truncated: true };
}

function toStatus(item: WorkItemDetail): PicaMobileTicketStatus {
  return { key: item.statusKey, name: item.statusName, isDone: item.isDone };
}

/**
 * Lists the first visible children and counts all of them.
 * @param children - Every child the ticket service let the account see, in
 * board order; archived ones are never among them.
 */
function toChildren(
  children: readonly WorkItemDetail[],
): PicaMobileTicketChildren {
  const listed = children.slice(0, PICA_MOBILE_MAXIMUM_TICKET_CHILDREN);

  return {
    items: listed.map((child) => ({
      key: child.key,
      title: child.title,
      status: toStatus(child),
    })),
    total: children.length,
    done: children.filter((child) => child.isDone).length,
  };
}

function toAssignee(item: WorkItemDetail): PicaMobileTicket["assignee"] {
  return item.assigneeId === null || item.assigneeName === null
    ? null
    : { id: item.assigneeId, name: item.assigneeName };
}

function toTicket(
  item: WorkItemDetail,
  children: readonly WorkItemDetail[],
): PicaMobileTicket {
  return {
    key: item.key,
    title: item.title,
    type: item.type,
    status: toStatus(item),
    project: { id: item.projectId, name: item.projectName },
    assignee: toAssignee(item),
    archived: item.archivedAt !== null,
    description: toDescription(item.description),
    children: toChildren(children),
  };
}

/**
 * Reads a ticket and its children through the ticket service, which applies
 * the current project and department visibility of the account to both and
 * leaves archived children out.
 * @returns The ticket, or `null` when it is missing or hidden from the account.
 */
async function readVisibleTicket(
  taskService: PicaMobileTicketsServices["taskService"],
  user: User,
  key: string,
): Promise<PicaMobileTicket | null> {
  try {
    const item = await taskService.getByKey(user, key);
    const children = await taskService.findSubtasks(user, item.id);

    return toTicket(item, children);
  } catch (error: unknown) {
    if (isHiddenTicket(error)) {
      return null;
    }

    throw error;
  }
}

/**
 * Answers `ticket_get` of Pica Mobile from the live Pages data.
 * @remarks
 * Every answer starts from the account the session belongs to right now and
 * reads through the ticket service, so a right taken away applies to the next
 * request. A ticket that does not exist, was deleted or is hidden from the
 * account is answered alike, with `gone` and nothing about it. Nothing is
 * written.
 */
export class PagesPicaMobileTickets implements PicaMobileTicketsProvider {
  private readonly resolveServices: () => Promise<PicaMobileTicketsServices>;

  /**
   * Creates the provider.
   * @param resolveServices - Resolves the Pages services when a request needs
   * them, so the listener works before the database does.
   */
  public constructor(
    resolveServices: () => Promise<PicaMobileTicketsServices>,
  ) {
    this.resolveServices = resolveServices;
  }

  /**
   * Reads one ticket for the account behind the session.
   * @param session - The account and session the connection authenticated with.
   * @param key - The key of the ticket, such as `TICKET-12`.
   * @returns The ticket or `gone`, or `sessionEnded` when the session no longer holds.
   */
  public async readTicket(
    session: PicaMobileSessionIdentity,
    key: string,
  ): Promise<PicaMobileTicketOutcome> {
    const services = await this.resolveServices();
    const user = await readCurrentSessionUser(services.authService, session);

    if (user === null) {
      return { kind: "sessionEnded" };
    }

    const ticket = await readVisibleTicket(services.taskService, user, key);

    return {
      kind: "ready",
      payload: ticket === null ? GONE : { access: "ok", ticket },
    };
  }
}
