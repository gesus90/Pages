/**
 * The isolated Pages instance for the Android end-to-end run with Pica Mobile,
 * `pnpm run android-e2e <command>`. It builds the chosen commit, starts it with
 * its own PostgreSQL server and data directory, seeds fixed test data for
 * two accounts and a reader, replaces every provider by its simulation,
 * puts the local entrance in front of the Mobile file routes, checks that the
 * instance is ready and removes everything at the end. See `docs/AndroidE2e.md`.
 */
import { runAndroidE2eCommand } from "./android-e2e/e2e-command-line";

process.exitCode = await runAndroidE2eCommand(process.argv.slice(2));
