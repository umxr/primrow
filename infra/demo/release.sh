#!/usr/bin/env bash
# GitHub Actions releases the demo with this script. See infra/README.md.
#   release.sh plan   shows what the release changes
#   release.sh apply  releases it when APPROVED has the same changes
#   release.sh check  waits until the demo with PRIMROW_DOMAIN operates
# All people can read the log, so it shows the output of Terraform only after an error.
set -euo pipefail
cd "$(dirname "$0")"

files="$(mktemp -d)"
trap 'rm -rf "$files"' EXIT

fail() {
  tail -n 30 "$files/log" >&2
  exit 1
}
run() { "$@" >"$files/log" 2>&1 || fail; }

# Terragrunt can change its folder, so the path of the plan is absolute.
make_plan() {
  run terragrunt plan -input=false "-out=$files/plan" "$@"
  terragrunt show -json "$files/plan" >"$files/plan.json" 2>"$files/log" || fail
  changes="$(jq -r '.resource_changes[] | select(.change.actions | . != ["no-op"] and . != ["read"])
    | "\(.change.actions | join("+")) \(.address)"' "$files/plan.json" | LC_ALL=C sort)"
  if [ -z "$changes" ]; then return; fi

  # AWS lets GitHub change only these. It refuses other changes too late, when the old server is
  # already away.
  usual="delete+create aws_lightsail_instance.server
delete+create aws_lightsail_instance_public_ports.server
delete+create aws_lightsail_static_ip_attachment.server"
  tags="$(jq -r '.resource_changes[] | select(.address == "aws_lightsail_instance.server")
    | .change | "\(.before.tags.server // "none"), then \(.after.tags.server // "none")"' "$files/plan.json")"
  if [ "$changes" != "$usual" ] || [ "$tags" != "primrow-demo, then primrow-demo" ]; then
    printf 'A person must release this version, as infra/README.md tells. GitHub can only replace the server of the demo, but this release has:\n%s\nTag of the server: %s\n' \
      "$changes" "$tags" >&2
    exit 1
  fi
}

case "${1:-}" in
  plan)
    # Without a lock, because this job must not write.
    make_plan -lock=false
    echo "$changes"
    ;;
  apply)
    make_plan
    if [ -z "${APPROVED:-}" ] || [ "$changes" != "$APPROVED" ]; then
      printf 'The changes are not the approved ones. Start the release again. They are now:\n%s\n' "$changes" >&2
      exit 1
    fi
    run terragrunt apply -input=false "$files/plan"
    ;;
  check)
    # The first start builds all images on a slow server.
    for address in "api.$PRIMROW_DOMAIN/readyz" "$PRIMROW_DOMAIN" "$PRIMROW_DOMAIN/docs/" "$PRIMROW_DOMAIN/demo/search?q=coffee"; do
      until curl -fsS --max-time 10 -o /dev/null "https://$address" 2>"$files/log"; do
        if [ "$SECONDS" -gt 2400 ]; then
          echo "https://$address does not answer after 40 minutes: $(cat "$files/log")" >&2
          exit 1
        fi
        sleep 15
      done
      echo "ok: https://$address"
    done
    ;;
  *)
    echo "Use: release.sh plan, apply or check" >&2
    exit 1
    ;;
esac
