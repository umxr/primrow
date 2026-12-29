#!/usr/bin/env bash
# Prepares the operating system of the server for a long life. Runs one time as root, after Docker is
# installed. A second run changes nothing. infra/store/protect-test.sh proves it in CI.
set -euo pipefail

# Ubuntu installs its security updates each day, but a new kernel operates only after a restart. The
# copy of the night is complete at this time, and Docker starts Primrow again.
cat >/etc/apt/apt.conf.d/52primrow <<'EOT'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
EOT

cat >/etc/logrotate.d/primrow <<'EOT'
/var/log/primrow.log {
  weekly
  rotate 8
  compress
  missingok
  notifempty
}
EOT

# The cloud gives the start script of the server at this address, with the key of the copies. No
# container needs it. Docker keeps its chain DOCKER-USER for such rules, also after a restart of Docker.
cat >/etc/systemd/system/primrow-metadata.service <<'EOT'
[Unit]
Description=Containers cannot read the start script of the server
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'iptables -C DOCKER-USER -d 169.254.169.254 -j DROP || iptables -I DOCKER-USER -d 169.254.169.254 -j DROP'

[Install]
WantedBy=multi-user.target
EOT
systemctl daemon-reload
systemctl enable --now primrow-metadata.service
