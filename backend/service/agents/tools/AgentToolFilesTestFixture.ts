import { randomUUID } from "node:crypto";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

/** Creates an empty private tools directory below the Pages temporary folder. */
export async function createToolsRoot(): Promise<string> {
  const root = pagesTempDirectory("agent-tool-files", randomUUID());
  await mkdir(root, { recursive: true, mode: 0o700 });
  return root;
}

/** Removes a tools directory created by {@link createToolsRoot}. */
export async function removeToolsRoot(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

/** Whether a path exists, without following a final link. */
export async function pathExists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

/** Writes a JSON (or any text) file below the tools directory, creating its folder. */
export async function writeToolsFile(
  root: string,
  relative: string,
  content: unknown,
): Promise<void> {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(
    file,
    typeof content === "string" ? content : JSON.stringify(content),
  );
}
