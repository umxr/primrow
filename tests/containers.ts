import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

/** `shareOpenSearch` starts the engine when a test file needs it. This removes it after the run. */
export default function setup() {
  const name = `primrow-test-${randomUUID()}`;
  process.env.SHARED_TEST_ENGINE = name;
  return async () => {
    // This also succeeds without a container. It fails without Docker, but then no engine exists.
    await promisify(execFile)("docker", ["rm", "--force", "--volumes", name]).catch(() => {});
  };
}
