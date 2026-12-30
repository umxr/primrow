#!/usr/bin/env bash
# Sends the theme blocks, the pixel and the permissions of this version to one Shopify app. Merchants
# do not get them before the owner releases them. See "Send a version to a Shopify app" in CONTRIBUTING.md.
#   SHOPIFY_APP_CONFIG=<the file of the app> scripts/send-shopify-app.sh v0.3.0
set -euo pipefail

version="$1"
refuse() {
  echo "Cannot send $version: $1" >&2
  exit 1
}

[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || refuse "use a version of Primrow, such as v0.3.0"
[ -n "${SHOPIFY_APP_CONFIG:-}" ] || refuse "SHOPIFY_APP_CONFIG is empty"

value() { sed -nE "s/^$1 *= *\"([^\"]*)\".*/\1/p" <<<"$SHOPIFY_APP_CONFIG"; }
# All people can read the log on GitHub, and Shopify CLI writes the name of the app there.
if [ "${GITHUB_ACTIONS:-}" = true ]; then
  address="$(value application_url)"
  for text in "$(value name)" "${address#https://}" "$(value client_id)"; do
    [ -z "$text" ] || echo "::add-mask::$text"
  done
fi

printf '%s\n' "$SHOPIFY_APP_CONFIG" >shopify.app.release.toml
node scripts/shopify-app.ts release >/dev/null

# Shopify accepts each name only one time, so the name also has the number of the run.
shopify app deploy --config release --no-release --no-input \
  --version "$version-${GITHUB_RUN_NUMBER:-0}.${GITHUB_RUN_ATTEMPT:-0}" \
  --source-control-url "https://github.com/umxr/primrow/tree/$version"
