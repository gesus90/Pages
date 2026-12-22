import type { CliCommand, CliInventoryEntry } from "./cli.mjs";

/** Rechecks the requested selection against the host's current CLI catalog before launch. */
export function requireCliSelection(
  command: CliCommand,
  inventory: CliInventoryEntry | null | undefined,
  inventoryError?: { pagesCode?: string },
): void;
