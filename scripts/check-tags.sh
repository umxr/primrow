#!/usr/bin/env bash
# Fails when a version in the manifest has no tag. release-please can lose a tag and still report
# success, and then it makes wrong versions or none.
set -euo pipefail

tags=$(git ls-remote --tags origin | cut -f2)
versions=$(jq -r 'to_entries[] | select(.value != "0.0.0") | "\(.key) \(.value)"' .release-please-manifest.json)
status=0
while read -r path version; do
  if [ -z "$path" ]; then continue; fi
  if [ "$path" = . ]; then
    tag="v$version"
  else
    name=$(jq -r --arg path "$path" '.packages[$path].component // ""' release-please-config.json)
    if [ -z "$name" ]; then name=$(jq -r '.name | split("/") | last' "$path/package.json"); fi
    tag="$name-v$version"
  fi
  if ! grep -qxF "refs/tags/$tag" <<<"$tags"; then
    echo "::error::No tag $tag. CONTRIBUTING.md tells how to repair this, in the section Versions."
    status=1
  fi
done <<<"$versions"
exit "$status"
