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

pnpm --filter "@primrow/$name" pack --pack-destination "$2"
