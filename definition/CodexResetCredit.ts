import { z } from "zod";

/**
 * The outcomes `account/rateLimitResetCredit/consume` names: the limit was
 * reset, no window was eligible, the account has no credit, or the same
 * attempt already completed a reset.
 */
export const CODEX_RESET_OUTCOMES = [
  "reset",
  "nothingToReset",
  "noCredit",
  "alreadyRedeemed",
] as const;
export type CodexResetOutcome = (typeof CODEX_RESET_OUTCOMES)[number];

/** The most reset credits a card names; a larger reported count is no figure Pages trusts. */
export const MAX_CODEX_RESET_CREDITS = 10_000;

/**
 * What the app server reports about the reset credits of an account.
 * @remarks
 * `availableCount` is the reported number of credits that can still be
 * redeemed. `expiresAt` is the ISO time at which the soonest expiring
 * available credit ends, `null` when no listed credit names an expiry; the
 * list the server returns may be shorter than the count.
 */
export interface CodexResetCreditsReading {
  readonly availableCount: number;
  readonly expiresAt: string | null;
}

/**
 * The reset credits of a Codex card.
 * @remarks
 * A card without this object has none to show. `canRedeem` is the server's
 * decision that the person reading the card may redeem one right now, which
 * only administrators may; the redemption checks the right again.
 */
export interface CodexResetCredits extends CodexResetCreditsReading {
  readonly canRedeem: boolean;
}

/** Validates the reset credits of a Codex card before the browser shows them. */
export const codexResetCreditsSchema = z.object({
  availableCount: z.number().int().positive().max(MAX_CODEX_RESET_CREDITS),
  expiresAt: z.string().min(1).max(40).nullable(),
  canRedeem: z.boolean(),
});

/**
 * What redeeming a reset credit answers.
 * @remarks
 * `outcome` is what Codex answered to the one call of the attempt. The card
 * shows the new state once the page has queried it anew.
 */
export interface CodexResetCreditAnswer {
  readonly outcome: CodexResetOutcome;
}

/** Validates the answer of a reset credit redemption before the browser shows it. */
export const codexResetCreditAnswerSchema = z.object({
  outcome: z.enum(CODEX_RESET_OUTCOMES),
});

/** Narrows a stored or reported outcome name. */
export function isCodexResetOutcome(
  value: unknown,
): value is CodexResetOutcome {
  return CODEX_RESET_OUTCOMES.some((outcome) => outcome === value);
}

/**
 * The reset credits a card names at a moment.
 * @param credits - The reported credits, `undefined` when none were reported.
 * @param now - The moment of display.
 * @returns The credits; `undefined` for no credit, and for a set whose soonest
 * expiry has passed, because the count then no longer says how many remain.
 * The next answer of Codex restores the true figure.
 */
export function visibleCodexResetCredits<
  Credits extends CodexResetCreditsReading,
>(credits: Credits | undefined, now: Date): Credits | undefined {
  if (credits === undefined || credits.availableCount <= 0) return undefined;
  if (credits.expiresAt === null) return credits;
  return Date.parse(credits.expiresAt) > now.getTime() ? credits : undefined;
}
