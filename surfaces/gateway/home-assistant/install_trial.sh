#!/bin/sh
# One-room Cync trial alongside the existing gateway. No disk imaging.
set -eu
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
[ "$(id -u)" = 0 ] || { echo 'Run with sudo on the gateway Pi.' >&2; exit 1; }
[ "$(uname -m)" = aarch64 ] || { echo 'This trial requires aarch64.' >&2; exit 1; }
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
. /etc/os-release
[ "$ID" = debian ] && [ "$VERSION_ID" = 13 ] || { echo 'Expected Debian 13.' >&2; exit 1; }
[ "$(df -Pk /var/lib | awk 'NR==2 {print $4}')" -gt 6291456 ] || { echo 'At least 6 GiB free required.' >&2; exit 1; }
grep -qw memory /sys/fs/cgroup/cgroup.controllers || { echo 'Memory controller disabled: enable cgroup_enable=memory and reboot before this trial.' >&2; exit 1; }
if ! command -v docker >/dev/null || ! command -v dockerd >/dev/null; then
 apt-get update
 apt-get install -y --no-install-recommends docker.io docker-cli ca-certificates
fi
command -v docker >/dev/null || { echo 'Docker CLI installation failed.' >&2; exit 1; }
systemctl enable --now docker
docker info >/dev/null
if docker container inspect rupert-home-assistant >/dev/null 2>&1; then
 echo 'Trial container already exists; inspect it instead of replacing it.' >&2; exit 1
fi
# A loopback-only listener keeps onboarding behind an SSH tunnel.
if ss -ltnH | awk '{print $4}' | grep -Eq '(^|:)8123$'; then
 echo 'Port 8123 is in use; leaving the existing service alone.' >&2; exit 1
fi
zone=${RUPERT_TIMEZONE:-America/New_York}
case "$zone" in ''|*[!A-Za-z0-9_/+-]*) echo 'RUPERT_TIMEZONE is not a time zone name.' >&2; exit 1 ;; esac
[ -f "/usr/share/zoneinfo/$zone" ] || { echo "This Pi knows no time zone $zone." >&2; exit 1; }
install -d -m 700 /var/lib/rupert-home-assistant
image=ghcr.io/home-assistant/home-assistant:2026.12.0
docker pull "$image"
digest=$(docker image inspect "$image" --format '{{index .RepoDigests 0}}')
case "$digest" in ghcr.io/home-assistant/home-assistant@sha256:*) ;; *) echo 'Image digest unavailable' >&2; exit 1;; esac
printf '%s\n' "$digest" > /var/lib/rupert-home-assistant/image-digest.txt
chmod 600 /var/lib/rupert-home-assistant/image-digest.txt
docker run -d --name rupert-home-assistant \
 --restart=on-failure:3 --stop-timeout 60 \
 --memory=576m --memory-swap=768m --cpus=1.5 --pids-limit=512 \
 --log-driver=json-file --log-opt max-size=5m --log-opt max-file=2 \
 -e "TZ=$zone" \
 -v /var/lib/rupert-home-assistant:/config \
 -p 127.0.0.1:8123:8123 "$digest"
printf '%s\n' 'Trial started on Pi loopback port 8123.' \
 'Stop: sudo docker stop rupert-home-assistant' \
 'Status: sudo docker inspect rupert-home-assistant --format "{{json .State}}"' \
 'Configuration and image digest remain in /var/lib/rupert-home-assistant.'
