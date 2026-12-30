#!/usr/bin/env bash
# Packs the version of a tag for npm. It publishes nothing. See "Publish to npm" in CONTRIBUTING.md.
#   scripts/pack-npm.sh sdk-v0.1.1 <folder for the file>
set -euo pipefail

tag="$1"
refuse() {
  echo "Cannot pack $tag: $1" >&2
  exit 1
}

[[ "$tag" =~ ^([a-z0-9-]+)-v([0-9]+\.[0-9]+\.[0-9]+)$ ]] || refuse "use the tag of a package, such as sdk-v0.1.1"
name="${BASH_REMATCH[1]}"
version="${BASH_REMATCH[2]}"
own="packages/$name/package.json"
[ -f "$own" ] || refuse "there is no $own"
[ "$(jq -r '.private // false' "$own")" = false ] || refuse "$name is private"
present="$(jq -r '"\(.name) \(.version)"' "$own")"
[ "$present" = "@primrow/$name $version" ] || refuse "$own has $present"

bun run --filter "@primrow/$name" build
# In the repository, the package gives its source files, which npm does not get. `publishConfig` has the
# fields for npm. Other programs read the package at the same time, so only a copy gets them.
copy="$(mktemp -d)"
trap 'rm -rf "$copy"' EXIT
tar -cf - --exclude node_modules -C "packages/$name" . | tar -xf - -C "$copy"
jq '. + (.publishConfig | del(.access)) | .publishConfig |= {access}' "$own" >"$copy/package.json"
mkdir -p "$2"
npm pack "$copy" --ignore-scripts --pack-destination "$2"
