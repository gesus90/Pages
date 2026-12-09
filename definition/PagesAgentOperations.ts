import { AGENT_TICKET_NAVIGATION_READ_OPERATIONS } from "./AgentTicketNavigation.js";

import type { ManagementResult } from "./Management";
import type { AgentFileResult } from "./AgentFileOperations.js";
import type { AutomationReadResult } from "./AutomationOperations";
import type { AgentPlanStepProgressReceipt } from "./AgentPlanStepProgress.js";
import type { AgentSwarmToolResult } from "./AgentPlanSwarmOperations.js";
import type { AgentPlanStepReportReceipt } from "./AgentPlanStepReport.js";
import type { AgentPlanWorkView } from "./AgentPlanWork.js";
import type { AgentPlanCleanupFailure } from "./AgentPlanCleanupResource.js";
import type { ForcedReleaseRefusal } from "./AgentPlanForcedRelease.js";
import type { AgentAssetDownload } from "./AgentAssetTransfer.js";
import type {
  AgentTicketDescriptionRange,
  AgentWikiPageRange,
} from "./AgentTextRange.js";
import type { AgentExtensionReadResult } from "./AgentExtensions.js";
import type { AgentAdminReadResult } from "./AgentAdministration.js";
import type { ProjectDeletionScope } from "./AgentProjectDeletion.js";
import type { AgentWorkspaceReadResult } from "./AgentWorkspaceOperations.js";
import type {
  AgentPlanIssueEntry,
  AgentPlanReadResult,
} from "./AgentPlanOperations.js";
import type { PageAgentReadResult } from "./PageAgentOperations.js";
import type { AgentImportPlan } from "./AgentImportManifest.js";
import type { AgentStructuredImportPlan } from "./AgentStructuredImportManifest.js";
import type {
  AgentAssignmentTargets,
  AgentTicketLinks,
  AgentTicketSearch,
  AgentTicketTree,
} from "./AgentTicketNavigation.js";
import type { AgentMilestones, AgentTicket } from "./AgentTickets.js";
import type { AgentTicketChecklist } from "./AgentTicketChecklist.js";
import type { AgentWikiComments } from "./AgentWikiComments.js";
import type { AgentSourceSearch } from "./AgentSourceSearch.js";
import type { ChatSession } from "./ChatSessionOperations.js";
import type { WikiCover } from "./Wiki.js";

/** Read operations; every verified active account may read and plan within its scope. */
export const PAGES_AGENT_READ_OPERATIONS = [
  "projects.list",
  "projects.resolve",
  "projects.read",
  "wiki.page.read",
  "wiki.tree.read",
  "wiki.search",
  "wiki.import.plan",
] as const;

/**
 * Reads of tickets and milestones, which an agent needs before it can change
 * them: single reads, and the search, hierarchy, link and assignment target
 * reads that find the ticket to change.
 */
export const PAGES_AGENT_TICKET_READ_OPERATIONS = [
  "ticket.read",
  "ticket.checklist.read",
  "milestones.read",
  ...AGENT_TICKET_NAVIGATION_READ_OPERATIONS,
] as const;

/** Previews of structured imports; like every read they need no write right. */
export const PAGES_AGENT_STRUCTURED_READ_OPERATIONS = [
  "import.structured.plan",
] as const;

/**
 * Reading and changing the comments of wiki pages.
 * @remarks
 * Every verified active account is offered these, also without the write
 * capability: commenting needs the right to see the page, as in the wiki.
 */
export const PAGES_AGENT_COMMENT_OPERATIONS = [
  "wiki.comments.read",
  "wiki.comment.add",
  "wiki.comment.edit",
  "wiki.comment.resolve",
  "wiki.comment.delete",
] as const;

/** An implemented structured import preview. */
export type PagesAgentStructuredReadOperation =
  (typeof PAGES_AGENT_STRUCTURED_READ_OPERATIONS)[number];

/** An implemented comment operation. */
export type PagesAgentCommentOperation =
  (typeof PAGES_AGENT_COMMENT_OPERATIONS)[number];

/** An implemented ticket or milestone read. */
export type PagesAgentTicketReadOperation =
  (typeof PAGES_AGENT_TICKET_READ_OPERATIONS)[number];

/** An implemented read or planning operation. */
export type PagesAgentReadOperation =
  (typeof PAGES_AGENT_READ_OPERATIONS)[number];

/** Fixed wire limits, including the whole serialized UTF-8 response envelope. */
export const PAGES_AGENT_LIMITS = {
  requestBytes: 65_536,
  /** Base64 of a 5 MiB avatar plus the operation and revision fields. */
  managementAvatarEnvelopeBytes: 7 * 1_048_576,
  /** Plan edits can carry an editor-sized field, including JSON escaping. */
  planWriteEnvelopeBytes: 2 * 1_048_576,
  wikiContentBytes: 1_048_576,
  /** Worst-case JSON escaping of wiki text, plus the metadata budget. */
  wikiEnvelopeBytes: 6 * 1_048_576 + 65_536,
  responseBytes: 1_048_576,
  candidates: 100,
  treeNodes: 100,
  searchResults: 20,
  snippetCharacters: 200,
  textCharacters: 200,
} as const;

/**
 * The largest request envelope an operation may carry.
 * @param operation - The requested operation name; unknown values get the base limit.
 * @returns The limit in UTF-8 bytes of the serialized `{ operation, parameters }`.
 */
export function agentEnvelopeLimit(operation: unknown): number {
  if (operation === "users_set_avatar")
    return PAGES_AGENT_LIMITS.managementAvatarEnvelopeBytes;
  if (operation === "users_create" || operation === "users_update")
    return PAGES_AGENT_LIMITS.planWriteEnvelopeBytes;
  if (operation === "wiki.page.create" || operation === "wiki.page.setContent")
    return PAGES_AGENT_LIMITS.wikiEnvelopeBytes;
  if (
    operation === "plans.create" ||
    operation === "plans.update" ||
    operation === "plans.parameter.create" ||
    operation === "plans.parameter.update"
  )
    return PAGES_AGENT_LIMITS.planWriteEnvelopeBytes;
  return PAGES_AGENT_LIMITS.requestBytes;
}

/** A visible target offered for exact project resolution. */
export interface AgentProjectReference {
  readonly id: string;
  readonly name: string;
}

/** A visible project in the list an agent finds a project by when it knows no exact name. */
export interface AgentProjectSummary extends AgentProjectReference {
  readonly status: string;
}

/** The visible projects, ordered by name; `truncated` when more exist than the list holds. */
export interface AgentProjectList {
  readonly projects: readonly AgentProjectSummary[];
  readonly total: number;
  readonly truncated: boolean;
}

/** Explicit core fields without people, integration settings or invisible parent references. */
export interface AgentProjectDetails extends AgentProjectReference {
  readonly revision?: string;
  readonly description: string;
  readonly status: string;
  readonly progress: number;
  readonly startDate: string | null;
  readonly targetDate: string | null;
}

/** Page text for a visible target; no favorites, visits, people or attachment metadata. */
export interface AgentWikiPage {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly revision: number;
  readonly parentId: string | null;
  readonly scope: string;
  readonly projectId: string | null;
  /** A single emoji, or `null` when the page has no icon. */
  readonly icon: string | null;
  /** The visual cover, or `null` when the page has none. */
  readonly cover: WikiCover | null;
  /** What the page is tied to; a visible page implies visible targets. */
  readonly anchors: readonly AgentWikiAnchor[];
}

/** A department, milestone or epic a page is tied to. */
export interface AgentWikiAnchor {
  readonly kind: "department" | "milestone" | "epic";
  readonly targetId: string;
  /** Name of the target; `null` when it no longer exists. */
  readonly label: string | null;
}

/** A visible tree entry; parents outside the requested project or returned window are null. */
export interface AgentWikiNode {
  readonly id: string;
  readonly title: string;
  readonly parentId: string | null;
}

/** Bounded navigation with counts of visible nodes only. */
export interface AgentWikiTree {
  readonly nodes: readonly AgentWikiNode[];
  readonly total: number;
  readonly truncated: boolean;
  readonly nextCursor?: string | null;
}

/** A visible search passage without owner or project metadata. */
export interface AgentWikiSearchHit {
  readonly id: string;
  readonly title: string;
  readonly snippet: string;
}

/** Bounded search with counts derived by the same visibility query as the passages. */
export interface AgentWikiSearch {
  readonly results: readonly AgentWikiSearchHit[];
  readonly total: number;
  readonly truncated: boolean;
  readonly nextCursor?: string | null;
}

/** Business read/preview results; existing verify/name envelopes remain compatible. */
export interface PagesAgentReadResponse {
  readonly apiVersion: "1";
  readonly result:
    | ManagementResult
    | AgentFileResult
    | AgentPlanWorkView
    | AgentPlanStepReportReceipt
    | AgentPlanStepProgressReceipt
    | AgentSwarmToolResult
    | AgentAssetDownload
    | AgentProjectReference
    | AgentProjectList
    | AgentProjectDetails
    | AgentWikiPage
    | AgentWikiPageRange
    | AgentTicketDescriptionRange
    | AgentWikiTree
    | AgentWikiSearch
    | AgentSourceSearch
    | AgentImportPlan
    | AgentTicket
    | AgentTicketChecklist
    | AgentMilestones
    | AgentTicketSearch
    | AgentTicketTree
    | AgentTicketLinks
    | AgentAssignmentTargets
    | AgentWikiComments
    | AgentExtensionReadResult
    | AgentAdminReadResult
    | ProjectDeletionScope
    | AgentWorkspaceReadResult
    | AgentPlanReadResult
    | PageAgentReadResult
    | AutomationReadResult
    | { readonly sessions: readonly ChatSession[]; readonly total: number };
}

/** Version-one result of a structured import preview. */
export interface PagesAgentStructuredReadResponse {
  readonly apiVersion: "1";
  readonly result: AgentStructuredImportPlan;
}

/** Visible choices on ambiguity; no automatic selection even when the list is truncated. */
export interface AgentProjectCandidates {
  readonly candidates: readonly AgentProjectReference[];
  readonly truncated: boolean;
}

/** Public limit names, shared with the MCP error whitelist. */
export const AGENT_LIMIT_CONSTRAINTS = [
  "wikiContentBytes",
  "ticketDescriptionUtf16Units",
  "textRangeCharacters",
  "requestBytes",
  "responseBytes",
  "readResultBytes",
  "readChunkBytes",
  "importIndexEntries",
  "importFiles",
  "importFileBytes",
  "importContentBytes",
  "importPathBytes",
  "importSources",
  "importLinks",
  "importAssets",
] as const;

/** Fixed numeric rejection detail; never includes document text, credentials or target names. */
export interface AgentLimitDetails {
  readonly constraint: (typeof AGENT_LIMIT_CONSTRAINTS)[number];
  readonly limit: number;
}

/** Credential-safe, whitelisted business failure details. */
export interface AgentRevisionConflict {
  readonly currentRevision: number;
}

/**
 * Why Pages refused a user agent change or a text range, as a fixed name of its own.
 * @remarks
 * The public error code stays one of the fixed codes of the agent API; the
 * reason tells a client which input to change. The last five belong to text
 * ranges: `text_changed` (`CONFLICT`) says the text was saved since the
 * version the caller read, `range_text_mismatch` (`CONFLICT`) that the range
 * holds other text than expected, and `range_reversed`, `line_out_of_range`
 * and `column_out_of_range` (`INVALID_REQUEST`) that a position is unusable.
 * The rest belong to agent plans: `graph_invalid` (the graph check refused
 * the plan), `parameter_value_invalid` (a value does not fit its format),
 * `workspace_unavailable` (the workspace cannot be used), `plan_name_taken`
 * (another plan of the same team and project has the name),
 * `template_name_taken` (`CONFLICT`, a rename to a name the owner already
 * uses for another node template), `element_missing`
 * (a change names a node, connection or input the plan does not have, or one
 * of another kind) and `element_exists` (a node identifier or parameter name
 * is taken). The last three belong to the bulk change of checklist entries,
 * all `INVALID_REQUEST`: `checklist_items_invalid` (the list is not an
 * array, empty, too long or an entry is malformed), `checklist_item_duplicate` (an
 * entry is named twice) and `checklist_item_unknown` (an entry is not in the
 * checklist at the revision that was read). The reads of the run diagnosis
 * answer `INVALID_REQUEST` with `unknown_parameter` (a parameter
 * the read does not have), `parameter_invalid` (a malformed value),
 * `limit_out_of_range`, `time_invalid`, `time_range_reversed` (`from` after
 * `to`) and `cursor_invalid`.
 */
export const AGENT_REJECTION_REASONS = [
  "ticket_attachment_upload_required",
  "ticket_attachment_upload_unavailable",
  "ticket_attachment_unavailable",
  "operation_retired",
  "model_unavailable",
  "reasoning_unsupported",
  "reasoning_required",
  "default_model_unavailable",
  "sharing_target_unavailable",
  "configuration_invalid",
  "credentials_in_text",
  "parameter_reference_unavailable",
  "agent_limit_reached",
  "agent_running",
  "sharing_changes_required",
  "text_changed",
  "range_text_mismatch",
  "range_reversed",
  "line_out_of_range",
  "column_out_of_range",
  "graph_invalid",
  "plan_frame_repair_required",
  "parameter_value_invalid",
  "workspace_unavailable",
  "element_missing",
  "element_exists",
  "plan_script_invalid",
  "swarm_invalid",
  "swarm_remote_unsupported",
  "plan_script_profile_missing",
  "plan_name_taken",
  "template_name_taken",
  "plan_schema_unsupported",
  "source_not_visible",
  "plan_user_team_read_only",
  "clone_request_invalid",
  "clone_failed",
  "plan_running",
  "plan_resources_held",
  "plan_run_unavailable",
  "plan_run_unreadable",
  "plan_payload_missing",
  "plan_payload_corrupt",
  "plan_history_unavailable",
  "plan_start_rejection_record_failed",
  "plan_start_cleanup_unconfirmed",
  "plan_remote_unavailable",
  "plan_runner_payload_update_required",
  "plan_context_changed",
  "plan_workspace_conflict",
  "plan_recovery_cleanup_unconfirmed",
  "plan_recovery_diagnostic_unavailable",
  "plan_recovery_action_unavailable",
  "plan_recovery_revision_conflict",
  "plan_recovery_idempotency_conflict",
  "plan_recovery_review_required",
  "plan_recovery_native_resume_unavailable",
  "plan_recovery_checkpoint_invalid",
  "plan_recovery_checkpoint_too_large",
  "plan_recovery_workflow_unavailable",
  "plan_script_permission_denied",
  "plan_script_approval_required",
  "plan_owner_invalid",
  "plan_script_interpreter_unavailable",
  "plan_continuation_deleted",
  "checklist_items_invalid",
  "checklist_item_duplicate",
  "checklist_item_unknown",
  "step_report_invalid",
  "step_report_foreign",
  "step_report_closed",
  "time_required",
  "script_forbidden",
  "agent_unavailable",
  "plan_unavailable",
  "interpreter_unavailable",
  "sharing_target_invalid",
  "event_filter_invalid",
  "delete_after_success_invalid",
  "run_active",
  "revision_conflict",
  "operation_reused",
  "read_only",
  "confirmation_required",
  "validation",
  "unknown_parameter",
  "parameter_invalid",
  "limit_out_of_range",
  "time_invalid",
  "time_range_reversed",
  "cursor_invalid",
] as const;

export interface AgentRejectionReason {
  readonly reason: (typeof AGENT_REJECTION_REASONS)[number];
}

/** Why `report_step_result` refused a call. */
export type StepReportRejectionReason = Extract<
  (typeof AGENT_REJECTION_REASONS)[number],
  "step_report_invalid" | "step_report_foreign" | "step_report_closed"
>;

/** A refused step report; every problem says what the agent has to correct. */
export interface AgentStepReportRejection {
  readonly reason: StepReportRejectionReason;
  readonly problems: readonly string[];
}

/** The graph check refused a plan; every finding names its node and port. */
export interface AgentPlanGraphRejection {
  readonly reason: "graph_invalid";
  readonly issues: readonly AgentPlanIssueEntry[];
  readonly issueDetailsFiltered?: boolean;
}

/** A failed cleanup scan for one resource of the caller's own run. */
export interface AgentPlanCleanupRejection {
  readonly reason: "plan_recovery_cleanup_unconfirmed";
  readonly cleanupFailure: AgentPlanCleanupFailure;
}

/** A forced release the server refuses, with the attempt, step or fact that decided. */
export interface AgentPlanForcedReleaseRejection {
  readonly reason: "plan_forced_release_refused";
  readonly refusal: ForcedReleaseRefusal;
}

/** A refused automation input, with the paths and messages of its problems but never their values. */
export interface AgentInputRejection {
  readonly reason: "validation";
  readonly problems: readonly string[];
}

/** Business administration failures never include submitted values or credentials. */
export interface ManagementRejection {
  readonly reason: string;
}
/** String revision of the full business administration state. */
export interface ManagementRevisionConflict {
  readonly currentRevision: string;
}

export type AgentOperationDetails =
  | ManagementRejection
  | ManagementRevisionConflict
  | AgentInputRejection
  | AgentProjectCandidates
  | AgentLimitDetails
  | AgentRevisionConflict
  | AgentRejectionReason
  | AgentStepReportRejection
  | AgentPlanCleanupRejection
  | AgentPlanForcedReleaseRejection
  | AgentPlanGraphRejection;
