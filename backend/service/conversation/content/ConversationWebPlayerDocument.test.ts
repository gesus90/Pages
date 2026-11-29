import { expect, it } from "vitest";

import {
  PLAYER_BOOT_NAME,
  PLAYER_ENTRY_NAME,
  playerBootScript,
  playerEntryDocument,
  playerPolicy,
} from "./ConversationWebPlayerDocument";

import type { ConversationWebPackageManifest } from "@/definition/ConversationInteractiveContent";

function manifestOf(
  overrides: Partial<ConversationWebPackageManifest> = {},
): ConversationWebPackageManifest {
  return {
    format: "pages-web-package",
    version: 1,
    engine: { name: "godot", version: "4.3" },
    renderer: "compatibility",
    threads: false,
    executable: "game",
    files: [{ path: "game.js", sizeBytes: 3, sha256: "a".repeat(64) }],
    ...overrides,
  };
}

it("names the entry and the start script", () => {
  expect(PLAYER_ENTRY_NAME).toBe("index.html");
  expect(PLAYER_BOOT_NAME).toBe("pages-player.js");
});

it("builds the policy with the frame ancestor", () => {
  const policy = playerPolicy("'self'");
  expect(policy).toContain("default-src 'none'");
  expect(policy.endsWith("frame-ancestors 'self'")).toBe(true);
});

it("builds the entry page with an escaped title", () => {
  const html = playerEntryDocument(manifestOf({ title: `<a & "b" 'c'>` }));
  expect(html).toContain(
    "<title>&lt;a &amp; &quot;b&quot; &#39;c&#39;&gt;</title>",
  );
  expect(html).toContain('<script src="game.js"></script>');
  expect(playerEntryDocument(manifestOf())).toContain("<title>game</title>");
});

it("builds the start script with a safe literal", () => {
  const script = playerBootScript(manifestOf({ executable: "g</script>" }));
  expect(script).toContain('"mainPack":"g\\u003c/script>.pck"');
  expect(script).toContain('"game.js":3');
  expect(script).not.toContain("</script>");
});
