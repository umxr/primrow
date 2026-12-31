#!/usr/bin/env bash
# Gives the Shopify app of one more merchant to the server for stores:
#   infra/store/add-app.sh <address of Primrow>
# It asks for the client ID and the secret. They go through AWS as an encrypted message, which the server deletes.
# See infra/store/README.md.
set -euo pipefail

stop() {
  echo "$1" >&2
  exit 1
}
domain="${1:-}"
[ -n "$domain" ] || {
  sed -n '3p' "$0" >&2
  exit 2
}
[ -n "${AWS_PROFILE:-}" ] || stop "Select your account with export AWS_PROFILE=your-profile, and sign in with aws login"

# infra/modules/store and scripts/server.sh have the same name.
message=/primrow-store/app
ssm() { aws ssm "$1" --region eu-west-2 "${@:2}"; }
ip="$(aws lightsail get-static-ip --region eu-west-2 --static-ip-name primrow-store --query staticIp.ipAddress --output text)" ||
  stop "AWS has no server for stores, or you are not signed in. infra/store/make.sh makes the server."
ask() {
  curl --silent --output /dev/null --max-time 20 --write-out '%{http_code}' --resolve "$domain:443:$ip" "$@" || true
}
[ "$(ask "https://$domain/readyz")" = 200 ] || stop "Primrow does not answer at https://$domain"

read -rp "Client ID: " id
if [ -z "$id" ]; then
  echo "Nothing changed. To add an app later: infra/store/add-app.sh $domain"
  exit
fi
[[ "$id" =~ ^[0-9a-f]{32}$ ]] || stop "This is not a client ID. It has 32 characters, 0 to 9 and a to f. Nothing changed."
read -rsp "Secret (it does not show): " secret
echo
[[ "$secret" =~ ^[A-Za-z0-9_-]{20,}$ ]] || stop "This is not the secret of an app. Nothing changed."

# A server that does not take the message must not leave the secret in AWS.
trap 'ssm delete-parameter --name "$message" >/dev/null 2>&1 || true' EXIT
# Each user of a computer can read the words of a command, so the secret does not go there.
printf '%s' "$id:$secret" |
  ssm put-parameter --name "$message" --type SecureString --overwrite --value file:///dev/stdin >/dev/null
echo "The server takes the app in some minutes."
for try in $(seq 61); do
  if [ "$(ssm get-parameters --names "$message" --query 'length(Parameters)' --output text)" = 0 ]; then break; fi
  [ "$try" -le 60 ] || stop "The server did not take the app. Look at /var/log/primrow.log on the server."
  sleep 10
done
trap - EXIT
# The server refuses a message without the signature of Shopify, and without an app it does not have this address.
[ "$(ask --request POST "https://$domain/shopify/webhooks")" = 401 ] ||
  stop "The server took the app, but does not use it. Look at /var/log/primrow.log on the server."
cat <<EOT
Primrow has the app $id now.
In the network policy of this app in Shopify, permit only the address $ip
EOT
