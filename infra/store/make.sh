#!/usr/bin/env bash
# Makes the server for stores in your AWS account, and waits until it operates:
#   infra/store/make.sh <address of Primrow> <your email address> [Route 53 zone]
#   infra/store/make.sh search.example.com you@example.com
# It shows the plan of Terraform, and changes nothing before you answer "yes". A second start continues after
# an attempt that stopped. See infra/store/README.md.
set -euo pipefail
cd "$(dirname "$0")"

stop() {
  echo "$1" >&2
  exit 1
}
domain="${1:-}" email="${2:-}"
[[ "$domain" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ && "$email" =~ ^[^@\ ]+@[^@\ ]+$ ]] || {
  sed -n '3,4p' "$0" >&2
  exit 2
}
# Without a profile, the AWS program can use the account of a different project.
if [ -z "${AWS_PROFILE:-}" ] || ! account="$(aws sts get-caller-identity --query Account --output text)"; then
  stop "Select your account with export AWS_PROFILE=your-profile, and sign in with aws login"
fi

command -v node >/dev/null || stop "Install Node 24 first"

# The server gets this commit from GitHub. A changed file here can also be without the protection of the data.
git fetch --quiet origin
new="$(git ls-files --others --exclude-standard :/infra | grep -E '\.(tf|tofu|tfvars|hcl)(\.json)?$' | grep -v '\.terraform\.lock\.hcl$' || true)"
if [ -n "$new" ] || ! git diff --quiet HEAD || ! git merge-base --is-ancestor HEAD origin/main; then
  stop "This clone has changes that are not in the branch main on GitHub. Use a clean clone."
fi

export PRIMROW_AWS_ACCOUNT="$account" PRIMROW_STORE_DOMAIN="$domain" PRIMROW_ALERT_EMAIL="$email"
export PRIMROW_DNS_ZONE="${3-${domain#*.}}" PRIMROW_MAIL_DOMAIN="${PRIMROW_MAIL_DOMAIN:-}"

known="$(terragrunt output -json)" || stop "The state of Terraform is not known. The cause is above."
# The address, the zone and the domain of the emails that the last start used.
read -r address zone mail < <(node -e '
  const { dns_record, dns_zone, mail_records } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const mail = Object.keys(mail_records?.value ?? {}).map((name) => /^_dmarc\.(\S+)/.exec(name)?.[1]).find(Boolean);
  console.log(Object.keys(dns_record?.value ?? {})[0] ?? "none", dns_zone?.value || "none", mail ?? "none");' <<<"$known")
[ "$address" = none ] || [ "$address" = "$domain" ] ||
  stop "Your server has the address $address. A new address stops the search in the themes, so this command does not change it."
[ "$zone" = none ] || [ "$zone" = "$PRIMROW_DNS_ZONE" ] ||
  stop "Your server has its DNS records in the zone $zone, and Terraform would remove them. Write $zone as the third value."
[ "$mail" = none ] || [ "$mail" = "$PRIMROW_MAIL_DOMAIN" ] ||
  stop "Your server sends its emails from $mail, and Terraform would remove this service. First use: export PRIMROW_MAIL_DOMAIN=$mail"

lightsail() { aws lightsail "$1" --region eu-west-2 --output text "${@:2}"; }
address_of_server() { lightsail get-static-ip --static-ip-name primrow-store --query staticIp.ipAddress; }
ip=""
# Not through DNS, because a computer can remember for some minutes that a new name does not exist.
answers() {
  ip="$(address_of_server 2>/dev/null)" &&
    [ "$(curl --silent --output /dev/null --max-time 20 --write-out '%{http_code}' --resolve "$domain:443:$ip" "https://$domain/readyz")" = 200 ]
}

if [ "$address" = none ] || ! answers; then
  terragrunt apply
  if [ -z "$PRIMROW_DNS_ZONE" ]; then
    echo "Make this DNS record now, because the server needs it for its certificate: $domain A $(address_of_server)"
  fi
  echo "This command waits until Primrow answers. The first start of a new server usually needs 15 minutes."
  for try in $(seq 161); do
    if answers; then break; fi
    [ "$try" -le 160 ] ||
      stop "Primrow does not answer after 40 minutes. In the Lightsail console, open the server, select Connect using SSH, and look for the error in /var/log/primrow.log"
    sleep 15
  done
fi

# A copy of this server proves that the nightly copies operate. The bucket can also have the copies of an
# earlier server. Their names are the time in UTC.
begin="$(lightsail get-instance --instance-name primrow-store-server --query instance.createdAt)"
begin="$(node -p 'new Date(process.argv[1]).toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "")' "$begin")"
copies="$(terragrunt output -raw copies)"
for try in $(seq 21); do
  copy="$(aws s3api list-objects-v2 --region eu-west-2 --bucket "$copies" --start-after "$begin" --query 'Contents[0].Key' --output text)"
  if [ "$copy" != None ]; then break; fi
  [ "$try" -le 20 ] || stop "Primrow operates, but no copy of its data arrived in S3. Look at /var/log/primrow.log on the server."
  sleep 15
done

cat <<EOT
Primrow operates at https://$domain, and its address for the network policy in Shopify is $ip
If AWS sent you an email with the title "Subscription Confirmation", open its link. Without this, you get no alerts.

The server needs the Shopify app of your first merchant. If you do not have it now, press Return.
EOT
./add-app.sh "$domain"
