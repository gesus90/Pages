import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

import { pagesTempDirectory } from "@/backend/config/PagesTempDirectory";

import { RunsSocket } from "./RunsSocket";

/**
 * Isolated socket directories below the Pages temporary folder, removed after each test.
 * @remarks Names stay short because a socket path is limited to about 100 characters.
 */
export class RunsSocketSandbox {
  private readonly directories: string[] = [];
  private readonly sockets: RunsSocket[] = [];

  /** Creates an empty private directory and returns the socket path inside it. */
  public async socketPath(): Promise<string> {
    const parent = pagesTempDirectory("rs");
    await mkdir(parent, { recursive: true });
    const directory = await mkdtemp(`${parent}${path.sep}`);
    this.directories.push(directory);
    return path.join(directory, "c", "s");
  }

  /** Starts a listening socket whose lifetime ends with the sandbox. */
  public async serve(
    socketPath: string,
    wake: () => void,
    handleApi?: (input: unknown) => Promise<unknown>,
    endpoint?: "/v1/runner" | "/v1/engine",
  ): Promise<RunsSocket> {
    const socket = new RunsSocket(socketPath, wake, handleApi, endpoint);
    await socket.listen();
    this.sockets.push(socket);
    return socket;
  }

  /** Closes every started socket and deletes the directories. */
  public async dispose(): Promise<void> {
    await Promise.all(this.sockets.splice(0).map((socket) => socket.close()));
    await Promise.all(
      this.directories
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true })),
    );
  }
}
