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
# `python3 -m http.server` first searches a name for its address. No DNS answers here, so it needs 10 seconds.
sudo ip netns exec cloud python3 -c '
from http.server import SimpleHTTPRequestHandler
from socketserver import ThreadingTCPServer
ThreadingTCPServer(("169.254.169.254", 80), SimpleHTTPRequestHandler).serve_forever()' >/dev/null 2>&1 &
for _ in $(seq 150); do curl -sf --max-time 1 http://169.254.169.254/start.sh -o /dev/null && break; sleep 0.2; done

address=http://169.254.169.254/start.sh
read_start() { curl -sf --max-time 5 "$address"; }
# An error of Docker itself gives a different text.
in_container() { docker run --rm --entrypoint sh caddy:2 -c "wget -qO- -T $1 $2 >/dev/null 2>&1 && echo read || echo refused"; }
expect "the server can read its start script" yes "$(yes_if read_start)"
expect "a container can read it without the rule" read "$(in_container 5 "$address")"

# As the start script of the server. Not each Ubuntu has these programs.
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq unattended-upgrades logrotate >/dev/null
sudo ./protect.sh
expect "a container cannot read it" refused "$(in_container 5 "$address")"
expect "the server still can" yes "$(yes_if read_start)"
expect "a container can use the internet" read "$(in_container 20 https://example.com)"
sudo ./protect.sh
rules() { sudo iptables -t raw -S PREROUTING | grep -c 169.254.169.254 || true; }
expect "a second run adds no second rule" 1 "$(rules)"
sudo iptables -t raw -D PREROUTING -d 169.254.169.254 -j DROP
sudo ./protect.sh
expect "a second run repairs an absent rule" 1 "$(rules)"

# As a start of the server: no rule, and Docker starts a container that tries again and again.
docker run --detach --name reader --restart unless-stopped --entrypoint sh caddy:2 -c \
  "while true; do wget -qO- -T 1 $address >/dev/null 2>&1 && echo read || echo refused; sleep 0.05; done" >/dev/null
sudo systemctl stop docker.socket docker.service primrow-metadata.service
sudo iptables -t raw -D PREROUTING -d 169.254.169.254 -j DROP
expect "the rule is away" 0 "$(rules)"
sudo systemctl start docker.service
for _ in $(seq 50); do [ "$(docker logs reader 2>&1 | grep -c refused)" -gt 3 ] && break; sleep 0.2; done
expect "the rule comes back with Docker" 1 "$(rules)"
expect "the container tried it" yes "$(yes_if [ "$(docker logs reader 2>&1 | grep -c refused)" -gt 3 ])"
expect "it never read the script" 0 "$(docker logs reader 2>&1 | grep -c '^read$' || true)"
docker rm --force reader >/dev/null

# A rule that cannot start must stop the first start of the server.
sudo systemctl stop primrow-metadata.service
sudo mkdir -p /etc/systemd/system/primrow-metadata.service.d
printf '[Service]\nExecStartPre=/bin/false\n' | sudo tee /etc/systemd/system/primrow-metadata.service.d/broken.conf >/dev/null
expect "an absent rule is an error" no "$(yes_if sudo ./protect.sh)"
sudo rm /etc/systemd/system/primrow-metadata.service.d/broken.conf
expect "the next run is good" yes "$(yes_if sudo ./protect.sh)"

setting() { apt-config dump "$1" | cut -d'"' -f2; }
expect "Ubuntu installs its updates" "1 1" \
  "$(setting APT::Periodic::Update-Package-Lists) $(setting APT::Periodic::Unattended-Upgrade)"
expect "Ubuntu restarts for them after the copy of the night" "true 04:00" \
  "$(setting Unattended-Upgrade::Automatic-Reboot) $(setting Unattended-Upgrade::Automatic-Reboot-Time)"
expect "the program for the updates exists" yes "$(yes_if command -v unattended-upgrade)"

echo old | sudo tee /var/log/primrow.log >/dev/null
sudo logrotate --force /etc/logrotate.conf
expect "the log starts again" no "$(yes_if [ -s /var/log/primrow.log ])"
expect "the old one stays" old "$(sudo cat /var/log/primrow.log.1)"
