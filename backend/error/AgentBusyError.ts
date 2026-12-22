import { AgentError } from "./AgentErrors";

import type {
  AgentBusyDetail,
  AgentBusyReason,
} from "@/definition/AgentConnection";

function busyMessage(reason: AgentBusyReason, executions: number): string {
  switch (reason) {
    case "login":
      return "A login is running for this connection. Wait for it to finish or cancel it.";
    case "write":
      return "This connection is being changed right now. Try again in a moment.";
    case "read":
      return "A check or catalog refresh is running for this connection. Login, logout and changes of the access are possible after it.";
    case "executions":
      return `Agent runs using this connection right now: ${executions}. Login, logout and changes of the access are possible after they ended.`;
  }
}

/**
 * A connection refuses an operation because another one uses it right now.
 * @remarks
 * The code stays `login_in_progress` for a running login and
 * `check_in_progress` for every other reason, so callers that only read the
 * code keep working. The reason and the number of agent runs say what the
 * caller has to wait for.
 */
export class AgentBusyError extends AgentError {
  public readonly reason: AgentBusyReason;
  /** The number of agent runs that use the connection; 0 unless they are the reason. */
  public readonly executions: number;

  public constructor(reason: AgentBusyReason, executions = 0) {
    super(reason === "login" ? "login_in_progress" : "check_in_progress");
    this.name = "AgentBusyError";
    this.message = busyMessage(reason, executions);
    this.reason = reason;
    this.executions = executions;
  }

  /** The reason and the number of agent runs, as the client receives them. */
  public get detail(): AgentBusyDetail {
    return { reason: this.reason, executions: this.executions };
  }
}
