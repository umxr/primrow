#!/usr/bin/env bash
# Copies one fixed version of pstack into this project.
#   scripts/update-pstack.sh            Copy the version in .claude/pstack-version again
#   scripts/update-pstack.sh <commit>   Change to another commit of github.com/cursor/plugins
# Read the diff before you commit it, because agents obey these files.
set -euo pipefail
cd "$(dirname "$0")/.."

commit="${1:-$(cat .claude/pstack-version)}"
if [[ ! "$commit" =~ ^[0-9a-f]{40}$ ]]; then echo "Give a full commit ID (40 characters)"; exit 2; fi
target=.claude/skills/pstack
source=harness/pstack/claude-code
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git -C "$work" init -q
git -C "$work" remote add origin https://github.com/cursor/plugins.git
git -C "$work" sparse-checkout set "$source"
git -C "$work" fetch -q --depth 1 --filter=blob:none origin "$commit"
git -C "$work" checkout -q FETCH_HEAD

# Pictures and the tests of pstack itself are 90% of the size, and agents do not use them.
rm -rf "$work/$source/docs/guide/images" "$work/$source/skills/statechart/scripts/test"
rm -rf "$target"
mkdir -p "$(dirname "$target")"
cp -R "$work/$source" "$target"
echo "$commit" >.claude/pstack-version
echo "pstack $(node -p "require('./$target/plugin.json').version") at $commit"
