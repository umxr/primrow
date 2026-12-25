import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export const docker = async (...args: string[]) => (await run("docker", args)).stdout.trim();

export const TEST_RUN_LABEL = "primrow.test-run";

/**
 * Starts a container, and gives its ID. `tests/containers.ts` removes the container after the test
 * run, but it never removes the container of a script, because a script can need it later.
 */
export function startContainer(...args: string[]): Promise<string> {
  const run = process.env.TEST_RUN_PID;
  const label = run ? ["--label", `${TEST_RUN_LABEL}=${run}`] : [];
  return docker("run", "--detach", "--rm", ...label, ...args);
}
