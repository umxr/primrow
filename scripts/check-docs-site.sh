#!/usr/bin/env bash
# Examines the built documentation site, because a build without its theme or its menu also passes.
# Use: scripts/check-docs-site.sh <folder of the site>
set -euo pipefail
site="$(cd "$1" && pwd)"
cd "$(dirname "$0")/../docs"

failed=0
fail() { echo "FAILED: $1"; failed=1; }

for file in icon.svg logo.svg fonts/funnel-display.woff2 fonts/funnel-sans.woff2 assets/js/search-data.json; do
  [ -f "$site/$file" ] || fail "no $file"
done

grep -q "'/docs/assets/js/search-data.json'" "$site/assets/js/just-the-docs.js" ||
  fail "the search looks for its data in a wrong place"
url="$(sed -n 's/^url: *//p' _config.yml)"

# Without it, a visitor gets an empty page.
grep -q 'id="search-input"' "$site/404.html" || fail "no own page for an unknown address"
if grep -q '/404.html' "$site/index.html" "$site/assets/js/search-data.json"; then
  fail "the page for an unknown address is in the menu or in the search"
fi

for page in *.md; do
  html="${page%.md}.html" address="/docs/${page%.md}.html"
  if [ "$page" = README.md ]; then html=index.html address=/docs/; fi
  if [ ! -f "$site/$html" ]; then fail "no page for docs/$page"; continue; fi
  grep -qF "\"$address\"" "$site/assets/js/search-data.json" || fail "the search does not know docs/$page"
  grep -q 'id="search-input"' "$site/$html" || fail "no search on $html"
  grep -qE '<img src="/docs/logo.svg" alt="Primrow"' "$site/$html" || fail "no logo on $html"
  grep -qE "href=\"$address\" class=\"nav-list-link" "$site/index.html" ||
    fail "the menu does not have docs/$page"
  # Google shows this address.
  grep -qF "<link rel=\"canonical\" href=\"$url$address\"" "$site/$html" ||
    fail "a wrong canonical address on $html"
done

for html in "$site"/*.html; do
  # A link must go to the page of the site, and not to the Markdown file.
  if grep -oE 'href="[^":]*\.md[#"]' "$html"; then
    fail "a link to a Markdown file on $(basename "$html")"
  fi
  # Outside /docs/ is the home page of the domain, so a style or a link there does not operate.
  if grep -oE '(href|src)="/[^"]*"' "$html" | grep -v '="/docs/'; then
    fail "an address outside /docs/ on $(basename "$html")"
  fi
  # The canonical address is the only link of the head that a browser does not load.
  if grep -oE "<(script|img|iframe|link)[^>]* (href|src)=\"(https?:)?//[^\"]*\"|(from|import) *[(]?['\"](https?:)?//[^'\"]*" "$html" |
    grep -v '^<link rel="canonical"'; then
    fail "a file of a different site on $(basename "$html")"
  fi
done

# The links, the styles, the scripts and the pictures of all pages. All pages are in one folder, so a
# relative address starts there too.
for address in $(cat "$site"/*.html | grep -oE ' (href|src)="[^"#?]+' | sed 's|.*="||' | grep -vE '^([a-z]+:|//)' | sort -u); do
  file="${address#/docs/}"
  [ -f "$site/${file:-index.html}" ] || fail "no file for $address"
done
for css in "$site"/assets/css/*.css; do
  if grep -oE "(url[(]|@import) *[\"']?(https?:)?//[^\"')]*" "$css"; then
    fail "a file of a different site in $(basename "$css")"
  fi
  for address in $(grep -oE "url[(][\"']?[^\"':)?#]+[\"')?#]" "$css" | sed -E "s/^url[(][\"']?//; s/.$//" | sort -u); do
    case "$address" in
      /*) fail "$(basename "$css") has the address $address, and not one that starts at its folder" ;;
      *) [ -f "$site/assets/css/$address" ] || fail "no file for $address of $(basename "$css")" ;;
    esac
  done
done

if [ "$failed" -eq 0 ]; then echo "The site is complete"; fi
exit "$failed"
