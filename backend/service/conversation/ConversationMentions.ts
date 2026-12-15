import { CONVERSATION_ALL_ALIASES } from "@/definition/ConversationMention";
import type { ConversationMentionAlias } from "@/definition/ConversationMention";
import type { ConversationAccounts } from "./ConversationDirectory";

const MENTION = /(?<![\p{L}\p{N}_@])@[\p{L}\p{N}._-]{1,100}/gu;

/** An opening code fence: three or more backticks or tildes, indented by at most three spaces. */
const OPENING_FENCE = /^ {0,3}(`{3,}|~{3,})/u;

/** A line that closes a fence: only backticks or tildes and trailing spaces. */
const CLOSING_FENCE = /^ {0,3}(`+|~+)[^\S\n]*$/u;

/** A line of indented code starts with four spaces or a tab. */
const INDENTED_CODE = /^(?: {4}|\t)/u;

/**
 * Inline code: a run of backticks up to the next run of the same length
 * within the same paragraph, as Markdown reads it.
 */
const INLINE_CODE =
  /(?<![`\\])(`+)(?!`)(?:[^\n]|\n(?![^\S\n]*(?:\n|$)))*?(?<!`)\1(?!`)/gu;

/** A display name ends where no further letter of a name follows; a sentence may end right after it. */
const NAME_END = String.raw`(?![\p{L}\p{N}_]|[._-]+[\p{L}\p{N}_])`;

/** The sender and the accounts that name the members. */
interface MentionContext {
  readonly accounts: ConversationAccounts;
  readonly senderId: string;
}

/** Where the reading of the lines of a text stands. */
interface CodeBlockState {
  /** The fence of the open fenced code block; `null` outside one. */
  fence: string | null;
  isInIndentedCode: boolean;
  /** At the start of the text or after a blank line, where indented code may begin. */
  isAfterBreak: boolean;
}

/** A display name of several words and the member it names. */
interface SpacedName {
  readonly pattern: RegExp;
  readonly length: number;
  /** The member to mention; `null` for the sender, an account outside the conversation or a shared name. */
  readonly id: string | null;
}

/** Replaces every character but the line breaks, so the lines of the text stay where they are. */
function blank(part: string): string {
  return part.replace(/[^\n]/gu, " ");
}

function isClosingFence(line: string, fence: string): boolean {
  const match = CLOSING_FENCE.exec(line);
  return (
    match !== null &&
    match[1][0] === fence[0] &&
    match[1].length >= fence.length
  );
}

/** Tells whether a line belongs to a code block and moves the state past it. */
function isCodeLine(line: string, state: CodeBlockState): boolean {
  if (state.fence !== null) {
    if (isClosingFence(line, state.fence)) {
      state.fence = null;
      state.isAfterBreak = true;
    }
    return true;
  }
  const opening = OPENING_FENCE.exec(line);
  if (opening) {
    state.fence = opening[1];
    state.isInIndentedCode = false;
    return true;
  }
  if (line.trim() === "") {
    state.isAfterBreak = true;
    return false;
  }
  // Indented lines continue a paragraph; they are code only after a break.
  state.isInIndentedCode =
    INDENTED_CODE.test(line) && (state.isAfterBreak || state.isInIndentedCode);
  state.isAfterBreak = false;
  return state.isInIndentedCode;
}

/** The text without its fenced and indented code blocks and its inline code, each blanked. */
function withoutCode(text: string): string {
  const state: CodeBlockState = {
    fence: null,
    isInIndentedCode: false,
    isAfterBreak: true,
  };
  return text
    .split("\n")
    .map((line) => (isCodeLine(line, state) ? blank(line) : line))
    .join("\n")
    .replace(INLINE_CODE, blank);
}

/** The names that address a member besides the username: the display name without spaces and its first word. */
function aliasesOf(displayName: string): string[] {
  const trimmed = displayName.trim();
  return [
    trimmed.split(/\s+/u).join(""),
    trimmed.split(/\s+/u, 1).join(""),
  ].filter((alias) => alias !== "");
}

/** Every name of the members, lower case; an alias two members share addresses nobody. */
function namesOf(
  memberIds: readonly string[],
  context: MentionContext,
): {
  readonly usernames: ReadonlyMap<string, string>;
  readonly aliases: ReadonlyMap<string, string | null>;
} {
  const usernames = new Map<string, string>();
  const aliases = new Map<string, string | null>();
  for (const id of memberIds) {
    if (id === context.senderId) continue;
    const account = context.accounts.find(id);
    if (!account) continue;
    usernames.set(account.user.username.toLowerCase(), id);
    for (const alias of new Set(
      aliasesOf(account.user.displayName).map((name) => name.toLowerCase()),
    )) {
      const known = aliases.get(alias);
      aliases.set(alias, known === undefined || known === id ? id : null);
    }
  }
  return { usernames, aliases };
}

/** The words of a display name of several words, lower case; `null` for a name of one word. */
function spacedKeyOf(displayName: string): string | null {
  const words = displayName.trim().toLowerCase().split(/\s+/u);
  return words.length < 2 ? null : words.join(" ");
}

/** Escapes the characters a regular expression reads as syntax. */
function escapedWord(word: string): string {
  return word.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&");
}

function spacedPattern(key: string): RegExp {
  const words = key.split(" ").map(escapedWord);
  return new RegExp(`${words.join(String.raw`[^\S\n]+`)}${NAME_END}`, "iuy");
}

/**
 * The display names of several words of the members and the other active
 * accounts, longest first.
 * @remarks
 * Such a name names its account as a whole, before its first word could be
 * read as `@all` or another alias. The name of the sender or of an account
 * outside the conversation names nobody to mention; a name two members
 * share names nobody either.
 */
function spacedNamesOf(
  memberIds: readonly string[],
  context: MentionContext,
): SpacedName[] {
  const owners = new Map<string, string | null>();
  for (const id of memberIds) {
    const key = spacedKeyOf(context.accounts.find(id)?.user.displayName ?? "");
    if (key === null) continue;
    const target = id === context.senderId ? null : id;
    const known = owners.get(key);
    owners.set(key, known === undefined || known === target ? target : null);
  }
  for (const account of context.accounts.available(context.senderId)) {
    const key = spacedKeyOf(account.user.displayName);
    if (key !== null && !owners.has(key)) owners.set(key, null);
  }
  return [...owners]
    .map(([key, id]) => ({
      pattern: spacedPattern(key),
      length: key.length,
      id,
    }))
    .sort((left, right) => right.length - left.length);
}

/** The display name of several words written right at a position, if any. */
function spacedNameAt(
  text: string,
  position: number,
  spacedNames: readonly SpacedName[],
): SpacedName | undefined {
  return spacedNames.find((name) => {
    name.pattern.lastIndex = position;
    return name.pattern.test(text);
  });
}

function collectiveTargets(
  written: string,
  memberIds: readonly string[],
  visible: readonly ConversationMentionAlias[],
): readonly string[] | null {
  const trimmed = written.replace(/[._-]+$/u, "");
  if (CONVERSATION_ALL_ALIASES.includes(trimmed)) return memberIds;
  const matching = visible.filter(
    (alias) => alias.name === written || alias.name === trimmed,
  );
  return matching.length > 0
    ? matching.flatMap((alias) => alias.memberIds)
    : null;
}

function addAgentMentions(
  targets: readonly string[],
  memberIds: readonly string[],
  context: MentionContext,
  mentioned: Set<string>,
): void {
  for (const target of targets) {
    const account = context.accounts.find(target);
    if (
      target !== context.senderId &&
      memberIds.includes(target) &&
      account?.user.isAgent === true &&
      account.isAvailable
    )
      mentioned.add(target);
  }
}

/**
 * The members a text names with `@Name`, never the sender.
 * @param text - The text of the message.
 * @param memberIds - The members of the conversation.
 * @param context - The sender and the accounts that name the members.
 * @returns Each mentioned member once, in the order of the first mention.
 * @remarks
 * `@username` always names its account. The full display name, also one of
 * several words such as `@Lena Berg`, comes before every other reading, so
 * `@All Might` names All Might and not `@all`. The display name without
 * spaces and its first word, such as `@Lena` for Lena Berg, name a member as
 * well, as long as no other member of the conversation carries the same one.
 * A mention in inline code or in a fenced or indented code block names
 * nobody.
 */
export function findConversationMentions(
  text: string,
  memberIds: readonly string[],
  context: MentionContext,
): string[] {
  const { usernames, aliases } = namesOf(memberIds, context);
  const spacedNames = spacedNamesOf(memberIds, context);
  const mentioned = new Set<string>();
  const visibleAliases = context.accounts.aliasesFor(context.senderId);
  const prose = withoutCode(text);
  for (const match of prose.matchAll(MENTION)) {
    const spaced = spacedNameAt(prose, match.index + 1, spacedNames);
    if (spaced !== undefined) {
      if (spaced.id !== null) mentioned.add(spaced.id);
      continue;
    }
    const written = match[0].slice(1).toLowerCase();
    // A sentence may end right after the name, as in "Danke @Lena.".
    const trimmed = written.replace(/[._-]+$/u, "");
    const targets = collectiveTargets(written, memberIds, visibleAliases);
    if (targets !== null) {
      addAgentMentions(targets, memberIds, context, mentioned);
      continue;
    }
    const id =
      usernames.get(written) ??
      usernames.get(trimmed) ??
      aliases.get(written) ??
      aliases.get(trimmed);
    if (typeof id === "string") mentioned.add(id);
  }
  return [...mentioned];
}
