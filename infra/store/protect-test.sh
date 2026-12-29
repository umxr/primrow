#!/usr/bin/env bash
# Runs protect.sh on this computer, so it needs a Linux computer that nobody uses, such as one of CI.
set -euo pipefail
cd "$(dirname "$0")"
[ "${CI:-}" = true ] || { echo "Only for CI, because it changes the operating system" >&2; exit 1; }
expect() {
  if [ "$2" != "$3" ]; then echo "FAILED: $1 (expected $2, got $3)"; exit 1; fi
  echo "ok: $1"
}
yes_if() { "$@" >/dev/null 2>&1 && echo yes || echo no; }

# Takes the place of the cloud: a different network, which has the address with the start script.
sudo ip netns add cloud
sudo ip link add cloud-host type veth peer name cloud-peer netns cloud
sudo ip address add 192.0.2.1/30 dev cloud-host
sudo ip link set cloud-host up
sudo ip -n cloud address add 192.0.2.2/30 dev cloud-peer
sudo ip -n cloud address add 169.254.169.254/32 dev cloud-peer
sudo ip -n cloud link set cloud-peer up
sudo ip -n cloud route add default via 192.0.2.1
sudo ip route replace 169.254.169.254/32 via 192.0.2.2
sudo ip netns exec cloud python3 -m http.server 80 --bind 169.254.169.254 --directory "$PWD" >/dev/null 2>&1 &
for _ in $(seq 50); do curl -sf --max-time 1 http://169.254.169.254/start.sh -o /dev/null && break; sleep 0.2; done

read_start() { curl -sf --max-time 5 http://169.254.169.254/start.sh; }
read_in_container() { docker run --rm --entrypoint wget caddy:2 -qO- -T 5 http://169.254.169.254/start.sh; }
read_internet() { docker run --rm --entrypoint wget caddy:2 -qO- -T 20 https://example.com; }
expect "the server can read its start script" yes "$(yes_if read_start)"
expect "a container can read it without the rule" yes "$(yes_if read_in_container)"

# As the start script of the server. The computer of CI does not have it.
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq unattended-upgrades logrotate >/dev/null
sudo ./protect.sh
expect "a container cannot read it" no "$(yes_if read_in_container)"
expect "the server still can" yes "$(yes_if read_start)"
expect "a container can use the internet" yes "$(yes_if read_internet)"
sudo ./protect.sh
rules() { sudo iptables -S DOCKER-USER | grep -c 169.254.169.254; }
expect "a second run adds no second rule" 1 "$(rules)"
sudo systemctl restart docker
expect "the rule stays after a restart of Docker" "1 no" "$(rules) $(yes_if read_in_container)"
expect "the rule comes back when the server starts" enabled "$(systemctl is-enabled primrow-metadata.service)"

setting() { apt-config dump "$1" | cut -d'"' -f2; }
expect "Ubuntu installs its updates" "1 1" \
  "$(setting APT::Periodic::Update-Package-Lists) $(setting APT::Periodic::Unattended-Upgrade)"
expect "Ubuntu restarts for them after the copy of the night" "true 04:00" \
  "$(setting Unattended-Upgrade::Automatic-Reboot) $(setting Unattended-Upgrade::Automatic-Reboot-Time)"
expect "the program for the updates accepts the settings" yes "$(yes_if sudo unattended-upgrade --dry-run)"

echo old | sudo tee /var/log/primrow.log >/dev/null
sudo logrotate --force /etc/logrotate.conf
expect "the log starts again, and the old one stays" "old" "$(sudo zcat /var/log/primrow.log.1.gz)"
