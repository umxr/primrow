#!/usr/bin/env bash
# GitHub Actions asks the store server for the commit $1 with this script, and waits until the server has it.
# The server looks for a request each minute: see `release` in scripts/server.sh, and infra/store/README.md.
set -euo pipefail

[[ "${1:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "Use: release.sh <the 40 characters of a commit>" >&2
  exit 1
}
fail() {
  echo "$1" >&2
  exit 1
}

begin="$(date +%s)"
request="$1 $begin"
aws ssm put-parameter --name /primrow-store/request --value "$request" --overwrite >/dev/null
echo "The server gets the request in approximately one minute."

last=""
while true; do
  # AWS can be away for a moment, and the server possibly does the request already.
  if result="$(aws ssm get-parameter --name /primrow-store/result --query Parameter.Value --output text)"; then
    known=yes
    # A result of an earlier release has a different time.
    if [[ "$result" == "$request "* ]]; then result="${result#"$request "}"; else result=""; fi
    if [ "$result" != "$last" ]; then echo "$result"; fi
    last="$result"
  else
    known=""
  fi
  waited=$(($(date +%s) - begin))
  case "$last" in
    done*) exit ;;
    failed*) fail "The release failed. Read infra/store/README.md." ;;
    # The server refuses a request after 10 minutes, and then needs some time to tell it.
    "")
      if [ "$waited" -gt 780 ]; then
        [ -n "$known" ] || fail "AWS did not give the result. Look at the server. Read infra/store/README.md."
        fail "The server did not start the request, and it will not start it later. Read infra/store/README.md."
      fi
      ;;
    # The access to AWS ends after one hour.
    *) [ "$waited" -le 3300 ] || fail "The update did not end in 55 minutes. Look at the server. Read infra/store/README.md." ;;
  esac
  sleep 15
done
