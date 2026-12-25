import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { TEST_RUN_LABEL } from "./acceptance/docker.ts";
import { OPENSEARCH_IMAGE } from "./acceptance/opensearch.ts";
import { POSTGRES_IMAGE } from "./acceptance/postgres.ts";

const docker = async (...args: string[]) => (await promisify(execFile)("docker", args)).stdout;

function isActive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Removes the containers of the test runs that this function selects by their process ID. */
async function removeContainers(isSelected: (pid: number) => boolean) {
  const format = `{{.ID}} {{.Label "${TEST_RUN_LABEL}"}}`;
  const list = await docker(
    "ps",
    "--all",
    "--filter",
    `label=${TEST_RUN_LABEL}`,
    "--format",
    format,
  );
  const ids = list
    .split("\n")
    .map((line) => line.split(" "))
    .flatMap(([id, pid]) => (id && isSelected(Number(pid)) ? [id] : []));
  if (ids.length > 0) await docker("rm", "--force", "--volumes", ...ids);
}

/** Without this, many test files download the same image at the same time, which is much slower. */
const download = (image: string) =>
  docker("image", "inspect", image).catch(() => docker("pull", "--quiet", image));

/**
 * A test file removes its containers itself, but not when somebody stops the run or when its setup
 * is too slow. One engine that stays uses about 1 GB of memory.
 */
export default async function setup() {
  process.env.TEST_RUN_PID = String(process.pid);
  // The computer can give the process ID of a run that stopped to this run.
  const isOld = (pid: number) => pid === process.pid || !isActive(pid);
  // Without Docker there are no containers, and many tests do not need it.
  await removeContainers(isOld).catch(() => {});
  // A test that needs a missing image shows the error.
  await Promise.allSettled([OPENSEARCH_IMAGE, POSTGRES_IMAGE].map(download));
  return () => removeContainers((pid) => pid === process.pid).catch(() => {});
}
