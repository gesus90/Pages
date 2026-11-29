import { Check, RefreshCw, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ScrollViewport } from "@/app/components/ui/scroll-viewport";
import { Tooltip } from "@/app/components/ui/tooltip";
import { cn } from "@/app/lib/cn";

import { stepTodoList } from "../plan-agent-todo-model";
import { NOT_REPORTED, SidebarTitle } from "./console-sidebar-parts";

import type { AgentPlanStepResult } from "@/definition/AgentPlan";
import type { AgentPlanProgressItem } from "@/definition/AgentPlanProgress";
import type { StepTodo } from "../plan-agent-todo-model";

/** Length of the fade at the lower edge of the list, in px. */
const LIST_FADE_PX = 34;
const BOTTOM_EDGE = ["bottom"] as const;

/**
 * One entry: exactly one line of 28 px, the mark, then the text cut with „…“.
 * @remarks
 * A finished entry is muted, the current one bold. The full text stands in a
 * tooltip that opens after 1.5 s of rest, or at once on keyboard focus, and
 * is drawn outside the scroll area of the list, so the list never cuts it.
 */
function ConsoleTodoRow({
  todo,
}: {
  readonly todo: StepTodo;
}): React.ReactElement {
  const { t } = useTranslation();
  const text = todo.contractId ? `${todo.contractId} ${todo.text}` : todo.text;
  const status = t(
    `plans.console.terminal.sidebar.todoStatus.${todo.isInterrupted ? "interrupted" : todo.status}`,
  );
  return (
    <li className="min-w-0">
      <Tooltip content={text} isFloating className="flex w-full min-w-0">
        {(tooltipId) => (
          <button
            type="button"
            aria-label={`${status}: ${text}`}
            aria-describedby={tooltipId}
            className={cn(
              "flex h-7 w-full min-w-0 cursor-default items-center gap-2.5 rounded-md px-1 text-left text-[13px] leading-5 text-agent-console-foreground hover:bg-muted focus-visible:bg-muted focus-visible:outline-none",
              todo.status === "done" && "text-agent-console-muted",
              todo.status === "active" && "font-semibold",
            )}
          >
            <ConsoleTodoStatus status={todo.status} label={status} />
            <span className="min-w-0 flex-1 truncate">{text}</span>
          </button>
        )}
      </Tooltip>
    </li>
  );
}

/**
 * What the list belongs to, in one muted line 12/18: the node name and the
 * keys of its bound tickets, as `step · ticket`, cut with „…“.
 * @remarks
 * The full line with the ticket titles stands in the native title. Tickets
 * of records written before titles were kept show their key there too.
 */
function ConsoleTodoHeading({
  step,
}: {
  readonly step: AgentPlanStepResult;
}): React.ReactElement {
  const tickets = step.session?.contract?.tickets ?? [];
  const keys = tickets.map((ticket) => ticket.key);
  const titles = tickets.map((ticket) =>
    ticket.title ? `${ticket.key} ${ticket.title}` : ticket.key,
  );
  const text = [step.name, keys.join(", ")].filter(Boolean).join(" · ");
  const title = [step.name, ...titles].filter(Boolean).join(" · ");
  return (
    <p
      data-todo-heading=""
      title={title}
      className="min-w-0 truncate text-xs leading-4.5 text-agent-console-muted"
    >
      {text}
    </p>
  );
}

/**
 * The block "To-dos": the title, "done / total", the heading line and the entries.
 * @remarks
 * The entries are the list of {@link stepTodoList}, which the run bar counts
 * too. Without any entry the counter is the placeholder of the sidebar and
 * neither a list nor a text stands; the node name stays the heading line and
 * never stands in for an entry. The block takes the room the blocks below
 * leave; when the list is longer than that room, only the list scrolls and
 * fades out over its last 34 px with a mask, never with a painted color.
 */
export function ConsoleTodoList({
  step,
}: {
  readonly step: AgentPlanStepResult;
}): React.ReactElement {
  const { t } = useTranslation();
  const list = stepTodoList(step);
  const isNative = list.source === "agent";
  const heading = t("plans.console.terminal.sidebar.todos");
  return (
    <section
      aria-label={heading}
      data-console-todos=""
      className="flex min-h-0 min-w-0 flex-col py-3 min-[680px]:min-h-36 min-[680px]:flex-1"
    >
      <SidebarTitle
        title={heading}
        value={
          list.total > 0
            ? t("plans.console.terminal.sidebar.todoCount", {
                done: list.done,
                total: list.total,
              })
            : NOT_REPORTED
        }
        valueName="todos"
      />
      <ConsoleTodoHeading step={step} />
      {list.total > 0 ? (
        <ScrollViewport
          as="ul"
          key={isNative ? "agent" : "assignment"}
          data-agent-todo-list={isNative ? "" : undefined}
          fadeMode="mask"
          fadeEdges={BOTTOM_EDGE}
          fadeBottom={LIST_FADE_PX}
          containerClassName="mt-1 max-h-56 min-[680px]:max-h-none min-[680px]:flex-1"
          className="min-w-0"
        >
          {list.todos.map((todo) => (
            <ConsoleTodoRow key={todo.id} todo={todo} />
          ))}
        </ScrollViewport>
      ) : null}
    </section>
  );
}

function ConsoleTodoStatus({
  status,
  label,
}: {
  readonly status: AgentPlanProgressItem["status"];
  /** The translated state, which names an interruption apart from a failure. */
  readonly label: string;
}): React.ReactElement {
  const isOpen =
    status !== "done" && status !== "active" && status !== "failed";
  return (
    <span
      role="img"
      aria-label={label}
      data-todo-mark={status}
      className={cn(
        "flex size-[18px] shrink-0 items-center justify-center rounded-sm text-plan-todo-label",
        status === "done" && "bg-plan-todo-done",
        status === "active" && "bg-plan-todo-active",
        status === "failed" && "bg-plan-todo-failed",
        isOpen && "border-[1.5px] border-border",
      )}
    >
      {status === "done" ? (
        <Check aria-hidden="true" className="size-3" strokeWidth={3} />
      ) : null}
      {status === "active" ? (
        <RefreshCw
          aria-hidden="true"
          data-todo-spinner=""
          className="size-3 motion-safe:animate-todo-spin"
          strokeWidth={2.8}
        />
      ) : null}
      {status === "failed" ? (
        <X aria-hidden="true" className="size-3" strokeWidth={3} />
      ) : null}
    </span>
  );
}
