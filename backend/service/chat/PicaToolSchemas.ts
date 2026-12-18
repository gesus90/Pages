import { z } from "zod";

import { AGENT_READ_LIMITS } from "@/definition/AgentReadChunks";
import { CHAT_LIMITS } from "@/definition/Chat";
import { PROJECT_STATUS } from "@/definition/Project";
import { WORK_ITEM_TYPE } from "@/definition/Task";
import { countCharacters } from "@/definition/Wiki";

const identifier = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[\w-]+$/u);

const cursor = z.string().max(4000);

const ticketType = z.enum(Object.values(WORK_ITEM_TYPE));

/**
 * The longest text a write takes, such as a description, a page or a comment.
 * @remarks
 * Whole-text replacements keep their separate input budget; larger texts
 * use the bounded range tools. Read results have their own shared byte limits.
 */
const WRITE_TEXT_CHARACTERS = 20_000;

const writeText = z.string().max(WRITE_TEXT_CHARACTERS);

/** Markdown characters accepted by Pica's whole-page wiki writes. */
export const PICA_WIKI_CONTENT_CHARACTERS = 50_000;

const wikiContent = z
  .string()
  .refine((content) => countCharacters(content) <= PICA_WIKI_CONTENT_CHARACTERS)
  .meta({ maxLength: PICA_WIKI_CONTENT_CHARACTERS });

/** Base64 characters of one screenshot a tool may return: about 6 MB of image bytes. */
export const PICA_TOOL_IMAGE_CHARACTERS = 8_000_000;

/** The images one tool result carries at most. */
export const PICA_TOOL_IMAGES_PER_OUTCOME = 4;

/** The image types a tool result shows the model inline: Gemini, Claude and GPT read all three. */
export const PICA_TOOL_VIEW_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

const title = z.string().trim().min(1).max(500);

const projectName = z.string().trim().min(1).max(200);

/** Projects keep a shorter description than tickets, pages and milestones. */
const projectDescription = z.string().max(10_000);

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

const revision = z.number().int().min(1);

const wikiScope = z.enum(["project", "instance", "private"]);

const assignee = z
  .object({
    targetType: z.enum(["person", "group", "none"]),
    targetId: identifier.nullable(),
  })
  .strict();

/** Deliberately narrow native inputs of the reads; identity and execution options are never model arguments. */
export const PICA_READ_SCHEMAS = {
  projects_list: z.object({}).strict(),
  projects_read: z.object({ projectId: identifier }).strict(),
  departments_list: z.object({ cursor: cursor.optional() }).strict(),
  tickets_search: z
    .object({
      projectId: identifier,
      text: z.string().max(500).optional(),
      /** The server fills in the person of the conversation; the model never names it. */
      assignedToMe: z.boolean().optional(),
      statusId: identifier.optional(),
      type: ticketType.optional(),
      archived: z.boolean().optional(),
      limit: z.number().int().min(1).max(20).optional(),
      cursor: cursor.optional(),
    })
    .strict(),
  tickets_read: z.object({ ticketId: identifier }).strict(),
  assignment_targets_search: z
    .object({
      text: z.string().min(1).max(200).optional(),
      targetType: z.enum(["person", "group"]).optional(),
      projectId: identifier.optional(),
    })
    .strict(),
  tags_list: z.object({ cursor: cursor.optional() }).strict(),
  milestones_read: z.object({ projectId: identifier }).strict(),
  wiki_search: z
    .object({
      text: z.string().trim().min(1).max(200),
      projectId: identifier.optional(),
      cursor: cursor.optional(),
    })
    .strict(),
  wiki_tree_read: z
    .object({ projectId: identifier.optional(), cursor: cursor.optional() })
    .strict(),
  sources_search: z
    .object({
      question: z.string().trim().min(1).max(1000),
      projectId: identifier.optional(),
      limit: z.number().int().min(1).max(20).optional(),
    })
    .strict(),
  wiki_page_read: z.object({ pageId: identifier }).strict(),
  wiki_comments_read: z.object({ pageId: identifier }).strict(),
} as const;

const TICKET_WRITE_SCHEMAS = {
  tickets_create: z
    .object({
      projectId: identifier,
      type: ticketType,
      title,
      description: writeText,
      statusId: identifier.nullable(),
      parentId: identifier.nullable(),
      assignee: assignee.optional(),
      departmentIds: z.array(identifier).max(50).optional(),
    })
    .strict(),
  tickets_set_title: z
    .object({
      ticketId: identifier,
      expectedTitle: z.string().max(500),
      title,
    })
    .strict(),
  tickets_set_status: z
    .object({
      ticketId: identifier,
      expectedStatusId: identifier,
      statusId: identifier,
    })
    .strict(),
  tickets_set_description: z
    .object({
      ticketId: identifier,
      expectedDescription: writeText,
      description: writeText,
    })
    .strict(),
  tickets_set_assignee: z
    .object({
      ticketId: identifier,
      targetType: assignee.shape.targetType,
      targetId: identifier.nullable(),
      expectedAssigneeId: identifier.nullable(),
      expectedAssigneeGroupId: identifier.nullable(),
    })
    .strict(),
  tickets_set_tags: z
    .object({
      ticketId: identifier,
      tagIds: z.array(identifier).max(50),
      expectedTagIds: z.array(identifier).max(50),
    })
    .strict(),
  tickets_set_departments: z
    .object({
      ticketId: identifier,
      departmentIds: z.array(identifier).max(50),
      expectedDepartmentIds: z.array(identifier).max(50),
    })
    .strict(),
  tickets_set_parent: z
    .object({
      ticketId: identifier,
      expectedParentId: identifier.nullable(),
      parentId: identifier.nullable(),
    })
    .strict(),
  tickets_set_milestone: z
    .object({
      ticketId: identifier,
      expectedMilestoneId: identifier.nullable(),
      milestoneId: identifier.nullable(),
    })
    .strict(),
  tickets_delete: z.object({ ticketId: identifier }).strict(),
  tickets_archive: z
    .object({
      ticketId: identifier,
      children: z.enum(["include", "keep"]).optional(),
      confirmed: z.boolean().optional(),
    })
    .strict(),
  tickets_archive_selection: z
    .object({
      ticketIds: z.array(identifier).min(1).max(100),
      selectionToken: z
        .string()
        .regex(/^[0-9a-f]{64}$/u)
        .optional(),
      confirmed: z.boolean().optional(),
    })
    .strict(),
  tickets_restore: z.object({ ticketId: identifier }).strict(),
} as const;

const PROJECT_WRITE_SCHEMAS = {
  projects_create: z
    .object({
      name: projectName,
      description: projectDescription,
      status: z.enum(Object.values(PROJECT_STATUS)),
      departmentIds: z.array(identifier).max(100),
    })
    .strict(),
  projects_set_name: z
    .object({ projectId: identifier, name: projectName })
    .strict(),
  projects_set_description: z
    .object({ projectId: identifier, description: projectDescription })
    .strict(),
  projects_set_status: z
    .object({
      projectId: identifier,
      status: z.enum(Object.values(PROJECT_STATUS)),
    })
    .strict(),
  projects_set_dates: z
    .object({
      projectId: identifier,
      startDate: date.nullable(),
      targetDate: date.nullable(),
    })
    .strict(),
} as const;

const MILESTONE_WRITE_SCHEMAS = {
  milestones_create: z
    .object({
      projectId: identifier,
      name: title,
      description: writeText,
      startAt: date.nullable(),
      dueAt: date.nullable(),
    })
    .strict(),
  milestones_set_name: z
    .object({
      milestoneId: identifier,
      expectedName: z.string().max(500),
      name: title,
    })
    .strict(),
  milestones_set_description: z
    .object({
      milestoneId: identifier,
      expectedDescription: writeText,
      description: writeText,
    })
    .strict(),
  milestones_set_status: z
    .object({
      milestoneId: identifier,
      expectedStatus: z.enum(["open", "completed", "archived"]),
      status: z.enum(["open", "completed", "archived"]),
    })
    .strict(),
  milestones_set_start_at: z
    .object({
      milestoneId: identifier,
      expectedStartAt: date.nullable(),
      startAt: date.nullable(),
    })
    .strict(),
  milestones_set_due_at: z
    .object({
      milestoneId: identifier,
      expectedDueAt: date.nullable(),
      dueAt: date.nullable(),
    })
    .strict(),
  milestones_delete: z
    .object({ projectId: identifier, milestoneId: identifier })
    .strict(),
} as const;

const WIKI_WRITE_SCHEMAS = {
  wiki_page_create: z
    .object({
      projectId: identifier.nullable(),
      scope: wikiScope.optional(),
      parentId: identifier.nullable(),
      title,
      content: wikiContent,
      icon: z.string().min(1).max(50).nullable().optional(),
    })
    .strict(),
  wiki_page_set_title: z
    .object({ pageId: identifier, expectedRevision: revision, title })
    .strict(),
  wiki_page_set_content: z
    .object({
      pageId: identifier,
      expectedRevision: revision,
      content: wikiContent,
    })
    .strict(),
  wiki_page_move: z
    .object({
      pageId: identifier,
      expectedRevision: revision,
      projectId: identifier.nullable(),
      scope: wikiScope.optional(),
      parentId: identifier.nullable(),
      beforeId: identifier.nullable(),
    })
    .strict(),
  wiki_page_delete: z
    .object({ pageId: identifier, expectedRevision: revision })
    .strict(),
  wiki_comment_add: z
    .object({
      pageId: identifier,
      body: writeText.trim().min(1),
      parentId: identifier.nullable(),
      quote: z.string().trim().min(1).max(500).nullable(),
    })
    .strict(),
  wiki_comment_edit: z
    .object({ commentId: identifier, body: writeText.trim().min(1) })
    .strict(),
  wiki_comment_resolve: z
    .object({ commentId: identifier, resolved: z.boolean() })
    .strict(),
  wiki_comment_delete: z.object({ commentId: identifier }).strict(),
} as const;

/**
 * The native inputs of the writes on user level: tickets, projects,
 * milestones, wiki pages and comments.
 * @remarks
 * Changes carry the value or revision the model read last wherever the
 * operation behind them checks one, so a concurrent change ends in `CONFLICT`
 * instead of being overwritten; `null` stands for "none". No write manages
 * accounts, agents, connections, tags of the catalog or instance settings.
 */
export const PICA_WRITE_SCHEMAS = {
  ...TICKET_WRITE_SCHEMAS,
  ...PROJECT_WRITE_SCHEMAS,
  ...MILESTONE_WRITE_SCHEMAS,
  ...WIKI_WRITE_SCHEMAS,
} as const;

/** The tool with which Pica attaches a file it wrote to its answer. */
export const PICA_FILE_TOOL = "chat_file_create";

/** The extensions of the files Pica writes: text documents and SVG images. */
export const PICA_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  "md",
  "markdown",
  "txt",
  "csv",
  "json",
  "svg",
]);

/** A file name with one of {@link PICA_FILE_EXTENSIONS} and the complete text of the file. */
export const PICA_FILE_SCHEMA = z
  .object({
    fileName: z
      .string()
      .trim()
      .min(3)
      .max(CHAT_LIMITS.fileNameCharacters)
      .regex(/\.(?:md|markdown|txt|csv|json|svg)$/iu),
    content: z.string().min(1).max(CHAT_LIMITS.answerFileCharacters),
  })
  .strict();

/**
 * One screenshot a tool hands to the model as image data.
 * @remarks
 * The bridge hands it to the answer-file staging path without placing it in
 * the text of a tool result or the job journal.
 */
export const PICA_TOOL_IMAGE = z
  .object({
    mimeType: z.enum(["image/jpeg", "image/png"]),
    data: z.string().min(1).max(PICA_TOOL_IMAGE_CHARACTERS),
  })
  .strict();

/**
 * One image a tool read for the model, such as a picture attached to a chat.
 * @remarks
 * Unlike {@link PICA_TOOL_IMAGE} it never becomes an attachment of the
 * answer, and it never reaches the text of a tool result or the job journal.
 * Only the MCP route of Pica's bridge hands it on, as image content of the
 * tool result, because an MCP session may have no tool that opens a file.
 */
export const PICA_TOOL_VIEW = z
  .object({
    mimeType: z.enum(PICA_TOOL_VIEW_TYPES),
    data: z.string().min(1).max(PICA_TOOL_IMAGE_CHARACTERS),
  })
  .strict();

/** Bounded, credential-redacted JSON from existing services; no human-only receipts. */
export const PICA_TOOL_OUTCOME = z
  .object({
    ok: z.boolean(),
    result: z.string().max(AGENT_READ_LIMITS.totalBytes).nullable(),
    error: z.string().max(100).nullable(),
    images: z
      .array(PICA_TOOL_IMAGE)
      .max(PICA_TOOL_IMAGES_PER_OUTCOME)
      .optional(),
    views: z.array(PICA_TOOL_VIEW).max(PICA_TOOL_IMAGES_PER_OUTCOME).optional(),
  })
  .strict();

export type PicaToolOutcome = z.infer<typeof PICA_TOOL_OUTCOME>;
export type PicaToolView = z.infer<typeof PICA_TOOL_VIEW>;
export type PicaReadTool = keyof typeof PICA_READ_SCHEMAS;
export type PicaWriteTool = keyof typeof PICA_WRITE_SCHEMAS;

/** Tells whether a name is one of the native writes. */
export function isPicaWriteTool(name: string): name is PicaWriteTool {
  return Object.hasOwn(PICA_WRITE_SCHEMAS, name);
}
