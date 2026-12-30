// The release of the demo by GitHub Actions, with a false Terragrunt. It uses no AWS account.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../infra/demo/release.sh", import.meta.url));

const change = (address: string, actions: string[], server?: string) => ({
  address,
  change: { actions, before: server && { tags: { server } } },
});
const REPLACE = ["delete", "create"];
const PARTS = [
  change("aws_lightsail_instance_public_ports.server", REPLACE),
  change("aws_lightsail_static_ip_attachment.server", REPLACE),
  change("aws_lightsail_static_ip.server", ["no-op"]),
];
const RELEASE = [change("aws_lightsail_instance.server", REPLACE, "primrow-demo"), ...PARTS];
const APPROVED = [
  "delete+create aws_lightsail_instance.server",
  "delete+create aws_lightsail_instance_public_ports.server",
  "delete+create aws_lightsail_static_ip_attachment.server",
].join("\n");

function release(command: string, changes: object[], env: Record<string, string> = {}) {
  const folder = mkdtempSync(join(tmpdir(), "primrow-release-"));
  const plan = join(folder, "plan.json");
  const calls = join(folder, "calls");
  writeFileSync(plan, JSON.stringify({ resource_changes: changes }));
  writeFileSync(calls, "");
  writeFileSync(
    join(folder, "terragrunt"),
    `#!/bin/sh\necho "$1" >>"${calls}"\nif [ "$1" = show ]; then cat "${plan}"; else echo "private log"; fi\n`,
    { mode: 0o755 },
  );
  const { status, stdout, stderr } = spawnSync(SCRIPT, [command], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${folder}:${process.env.PATH}`, ...env },
  });
  return { status, stdout: stdout.trim(), stderr, calls: readFileSync(calls, "utf8").split("\n") };
}

it("shows only the names of the parts that a release changes", () => {
  const { status, stdout, stderr, calls } = release("plan", RELEASE);
  expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: APPROVED, stderr: "" });
  expect(calls).not.toContain("apply");
});

it("releases what the owner approved", () => {
  const { status, calls } = release("apply", RELEASE, { APPROVED });
  expect(status).toBe(0);
  expect(calls).toContain("apply");
});

it.each([
  ["the plan changed after the approval", RELEASE, "delete+create aws_lightsail_instance.server"],
  ["nobody approved it", RELEASE, ""],
])("does not release when %s", (_, changes, approved) => {
  const { status, calls } = release("apply", changes, { APPROVED: approved });
  expect(status).toBe(1);
  expect(calls).not.toContain("apply");
});

// AWS refuses these to GitHub. Terraform sees it only after it removed the address of the old server.
it.each([
  ["a DNS record", [...RELEASE, change('aws_route53_record.server["example.com"]', ["delete"])]],
  ["the address", [...RELEASE, change("aws_lightsail_static_ip.server", REPLACE)]],
  ["a server without the tag", [change("aws_lightsail_instance.server", REPLACE), ...PARTS]],
  ["the store", [change("aws_lightsail_instance.server", REPLACE, "primrow-store"), ...PARTS]],
])("stops before the approval when the release changes %s", (_, changes) => {
  const { status, stdout, stderr } = release("plan", changes);
  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain("A person must release this version");
});

it("has nothing to approve when the demo already has the version", () => {
  const { status, stdout } = release("plan", [
    change("aws_lightsail_instance.server", ["no-op"], "primrow-demo"),
  ]);
  expect({ status, stdout }).toEqual({ status: 0, stdout: "" });
});
