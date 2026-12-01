import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { CREATE_TICKET_STATE } from "@/app/lib/task-overlay-navigation";

interface DashboardCreateTicketLinkProps {
  readonly className: string;
}

/**
 * Renders the link that opens the tasks page with the dialog for a new ticket.
 * @remarks
 * The dialog needs the projects, statuses and people of the tasks page, so it
 * opens there. Callers show the link only to accounts that may create tickets;
 * the server checks the right again when the ticket is saved.
 */
export function DashboardCreateTicketLink({
  className,
}: DashboardCreateTicketLinkProps): React.ReactElement {
  const { t } = useTranslation();

  return (
    <Link className={className} state={CREATE_TICKET_STATE} to="/aufgaben">
      <Plus className="size-4" aria-hidden="true" />
      {t("dashboard.actions.newTicket")}
    </Link>
  );
}
