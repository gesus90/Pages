import { useEffect, useRef, useState } from "react";
import {
  useActionData,
  useLocation,
  useNavigate,
  useNavigation,
  useSearchParams,
} from "react-router";

import { isCreateTicketRequest } from "@/app/lib/task-overlay-navigation";
import { WORK_ITEM_CHILD_TYPE, WORK_ITEM_TYPE } from "@/definition/Task";

import type { action } from "@/app/routes/tasks-server";
import type { WorkItemDetail, WorkItemType } from "@/definition/Task";
import type { Dispatch, SetStateAction } from "react";

/** What the create and edit dialog starts with, and which ticket is selected. */
interface TasksDialogState {
  readonly isOpen: boolean;
  readonly mode: "create" | "edit";
  readonly selectedTaskId?: string | null;
  readonly task?: WorkItemDetail | null;
  readonly defaultProjectId?: string | null;
  readonly defaultParentId?: string | null;
  readonly defaultType?: WorkItemType;
  readonly defaultStatusId?: string | null;
}

/** Results after which the dialog closes and the ticket they name opens. */
const OPENING_INTENTS: ReadonlySet<string> = new Set([
  "create-task",
  "update-task",
  "github-import-issue",
  "github-link-issue",
  "github-resolve-conflict",
  "move-project",
]);

/** The dialog and selection of the tasks page and the actions that change them. */
export interface TasksDialog {
  readonly dialogState: TasksDialogState;
  readonly selectedTaskId: string | null;
  readonly setOpen: (isOpen: boolean) => void;
  readonly select: (key: string) => void;
  readonly openTask: (key: string) => void;
  readonly closeDetail: () => void;
  readonly restoreFocus: () => void;
  readonly openCreate: () => void;
  readonly quickCreate: (statusId: string) => void;
  readonly createSubtask: (parentTask: WorkItemDetail) => void;
  readonly editTask: (task: WorkItemDetail) => void;
}

function isBoardOverlay(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    "boardOverlay" in state &&
    state.boardOverlay === true
  );
}

function useTaskDetailNavigation(onSelect: (key: string) => void): {
  readonly openTask: (key: string) => void;
  readonly closeDetail: () => void;
  readonly restoreFocus: () => void;
} {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const opener = useRef<HTMLElement | null>(null);

  function openTask(key: string): void {
    const params = new URLSearchParams(searchParams);
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active.closest('[role="dialog"]') === null
    ) {
      opener.current = active;
    }
    onSelect(key);
    const isOpen = params.has("item");
    params.set("item", key);
    void navigate(`?${params.toString()}`, {
      preventScrollReset: true,
      replace: isOpen,
      state: { boardOverlay: isOpen ? isBoardOverlay(location.state) : true },
    });
  }

  function closeDetail(): void {
    if (isBoardOverlay(location.state)) {
      void navigate(-1);
      return;
    }
    const params = new URLSearchParams(searchParams);
    params.delete("item");
    void navigate(`?${params.toString()}`, {
      preventScrollReset: true,
      replace: true,
    });
  }

  return { openTask, closeDetail, restoreFocus: () => opener.current?.focus() };
}

/**
 * Opens the dialog for a new ticket when a link to the tasks page asked for it.
 * @remarks
 * The request is taken out of the history entry at once, so going back to the
 * board or loading it again shows the board without the dialog.
 */
function useCreateTicketRequest(
  setDialogState: Dispatch<SetStateAction<TasksDialogState>>,
  defaultProjectId: string | null,
): void {
  const location = useLocation();
  const navigate = useNavigate();
  const isRequested = isCreateTicketRequest(location.state);
  const address = `${location.pathname}${location.search}`;

  useEffect(() => {
    if (!isRequested) {
      return;
    }

    setDialogState((previous) => ({
      defaultProjectId,
      defaultType: WORK_ITEM_TYPE.TASK,
      isOpen: true,
      mode: "create",
      selectedTaskId: previous.selectedTaskId,
    }));
    void navigate(address, {
      preventScrollReset: true,
      replace: true,
      state: null,
    });
  }, [isRequested, address, defaultProjectId, navigate, setDialogState]);
}

/**
 * Keeps the dialog and the selected ticket of the tasks page.
 * @remarks
 * A finished create, update, import, link, resolve or move opens the resulting
 * ticket in the detail panel; archiving closes the panel. A link that asks for
 * a new ticket, such as the one of the dashboard, opens the create dialog.
 * @param selectedKey - Key of the ticket the page address selects.
 * @param filterProject - The project filter, which new tickets start in.
 */
export function useTasksDialog(
  selectedKey: string | null,
  filterProject: string,
): TasksDialog {
  const actionData = useActionData<typeof action>();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const [searchParams] = useSearchParams();
  const [dialogState, setDialogState] = useState<TasksDialogState>({
    isOpen: false,
    mode: "create",
    selectedTaskId: selectedKey,
  });
  const selectedTaskId = selectedKey ?? dialogState.selectedTaskId ?? null;
  const defaultProjectId = filterProject !== "all" ? filterProject : null;
  const handledAction = useRef<typeof actionData>(undefined);
  const detailNavigation = useTaskDetailNavigation((key) =>
    setDialogState((previous) => ({ ...previous, selectedTaskId: key })),
  );
  useCreateTicketRequest(setDialogState, defaultProjectId);

  useEffect(() => {
    if (
      navigation.state !== "idle" ||
      !actionData ||
      !actionData.ok ||
      handledAction.current === actionData
    ) {
      return;
    }

    handledAction.current = actionData;
    const params = new URLSearchParams(searchParams);

    if (OPENING_INTENTS.has(actionData.intent)) {
      setDialogState((previous) => ({ ...previous, isOpen: false }));

      if (actionData.key) {
        const key = actionData.key;

        setDialogState((previous) => ({ ...previous, selectedTaskId: key }));
        if (params.get("item") !== key) {
          params.set("item", key);
          void navigate(`?${params.toString()}`, { preventScrollReset: true });
        }
      }
    } else if (actionData.intent === "archive-task") {
      params.delete("item");
      void navigate(`?${params.toString()}`, {
        preventScrollReset: true,
        replace: true,
      });
    }
  }, [actionData, navigate, navigation.state, searchParams]);

  return {
    ...detailNavigation,
    createSubtask: (parentTask) =>
      setDialogState({
        defaultParentId: parentTask.id,
        defaultProjectId: parentTask.projectId,
        defaultType:
          WORK_ITEM_CHILD_TYPE[parentTask.type] ?? WORK_ITEM_TYPE.SUBTASK,
        isOpen: true,
        mode: "create",
        selectedTaskId,
      }),
    dialogState,
    editTask: (task) =>
      setDialogState({ isOpen: true, mode: "edit", selectedTaskId, task }),
    openCreate: () =>
      setDialogState({
        defaultProjectId,
        defaultType: WORK_ITEM_TYPE.TASK,
        isOpen: true,
        mode: "create",
        selectedTaskId,
      }),
    quickCreate: (statusId) =>
      setDialogState({
        defaultProjectId,
        defaultStatusId: statusId,
        defaultType: WORK_ITEM_TYPE.TASK,
        isOpen: true,
        mode: "create",
        selectedTaskId,
      }),
    select: (key) =>
      setDialogState((previous) => ({ ...previous, selectedTaskId: key })),
    selectedTaskId,
    setOpen: (isOpen) =>
      setDialogState((previous) => ({ ...previous, isOpen })),
  };
}
