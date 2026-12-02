import type { AgentSessionTokenUsage } from "./AgentSessionJournal";

/** The counts of one usage entry that say what its input consists of. */
type InputCounts = Pick<
  AgentSessionTokenUsage,
  | "inputTokens"
  | "outputTokens"
  | "cacheReadTokens"
  | "cacheWriteTokens"
  | "totalTokens"
  | "inputIncludesCache"
>;

/**
 * The whole input of usage entries and its part that came from neither the
 * cache nor went into it.
 * @remarks
 * `totalInputTokens` holds the uncached input, the cache reads and the cache
 * writes, each token once. A value is `null` while it cannot be proven: no
 * entry reported an input, or an entry's counting leaves open what its input
 * contains.
 */
export interface AgentSessionInputTotals {
  readonly totalInputTokens: number | null;
  readonly uncachedInputTokens: number | null;
}

/** The input parts of an entry whose input already contains the cache. */
function inclusiveInput(
  inputTokens: number,
  { cacheReadTokens, cacheWriteTokens }: InputCounts,
): AgentSessionInputTotals {
  const uncached =
    cacheReadTokens === null
      ? null
      : inputTokens - cacheReadTokens - (cacheWriteTokens ?? 0);
  return {
    totalInputTokens: inputTokens,
    uncachedInputTokens: uncached === null ? null : Math.max(0, uncached),
  };
}

/**
 * Whether the input of an entry without a verified counting contains the
 * cache, as its native total proves it.
 * @returns `true` when input and output make up the total, `false` when the
 * cache counts reported apart complete it, and `null` when nothing proves
 * either, such as an entry without a total.
 * @remarks
 * Entries stored before the counting of their adapter was verified carry no
 * counting; their native total still tells what the input contains.
 */
function inclusionByTotal(usage: InputCounts): boolean | null {
  const { inputTokens, outputTokens, totalTokens } = usage;
  if (inputTokens === null || outputTokens === null || totalTokens === null)
    return null;
  const cache = (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  if (inputTokens + outputTokens === totalTokens) return true;
  if (cache > 0 && inputTokens + cache + outputTokens === totalTokens)
    return false;
  return null;
}

/** Whether an entry's input contains the cache; `null` while nothing proves it. */
function entryInclusion(usage: InputCounts): boolean | null {
  if (usage.inputIncludesCache !== null) return usage.inputIncludesCache;
  const byTotal = inclusionByTotal(usage);
  if (byTotal !== null) return byTotal;
  // Without any cache both countings give the same input.
  const hasNoCache =
    usage.cacheReadTokens === 0 && (usage.cacheWriteTokens ?? 0) === 0;
  return hasNoCache ? true : null;
}

/**
 * Normalizes the input of one usage entry before it is summed with others.
 * @param usage - The counts of one turn or one model step as stored.
 * @returns The entry's whole and uncached input.
 * @remarks
 * Claude, OpenCode and Antigravity report the input without the cache, so
 * the cache reads and writes they report apart are added. Codex counts the
 * cache inside its input, derived from its total, so its input already is the
 * whole input and the cache counts are taken off only for the uncached part.
 * A cache count an entry did not report adds nothing. An entry without a
 * verified counting is read by its native total; an entry that reported no
 * cache at all is unambiguous, and any other stays open.
 */
export function entryInputTotals(usage: InputCounts): AgentSessionInputTotals {
  const { inputTokens, cacheReadTokens, cacheWriteTokens } = usage;
  if (inputTokens === null)
    return { totalInputTokens: null, uncachedInputTokens: null };
  const includesCache = entryInclusion(usage);
  if (includesCache === true) return inclusiveInput(inputTokens, usage);
  if (includesCache === false)
    return {
      totalInputTokens:
        inputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0),
      uncachedInputTokens: inputTokens,
    };
  return { totalInputTokens: null, uncachedInputTokens: null };
}

/** Sums one normalized part; an entry that reported input but no provable part leaves the sum open. */
function sumPart(
  entries: readonly InputCounts[],
  parts: readonly AgentSessionInputTotals[],
  field: keyof AgentSessionInputTotals,
): number | null {
  let sum: number | null = null;
  for (const [index, part] of parts.entries()) {
    const value = part[field];
    if (value !== null) sum = (sum ?? 0) + value;
    else if (entries[index]?.inputTokens != null) return null;
  }
  return sum;
}

/**
 * Normalizes every usage entry on its own and sums the results.
 * @param entries - Turns or model steps, each counted once; they may mix countings.
 * @returns The whole and uncached input of all entries.
 * @remarks
 * An entry that reported no input adds nothing, as in the other sums. An
 * entry whose input part cannot be proven leaves that sum open instead of
 * lowering it.
 */
export function sumInputTotals(
  entries: readonly InputCounts[],
): AgentSessionInputTotals {
  const parts = entries.map(entryInputTotals);
  return {
    totalInputTokens: sumPart(entries, parts, "totalInputTokens"),
    uncachedInputTokens: sumPart(entries, parts, "uncachedInputTokens"),
  };
}
