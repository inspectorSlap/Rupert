#!/usr/bin/env bash
#
# provision-otto.sh — take a bare Raspberry Pi OS Bookworm (64-bit) Lite image to
# a finished Otto kiosk: Chromium in kiosk mode under cage (Wayland), auto-login,
# hardware watchdog, nightly reboot, and sensible resilience. Idempotent — safe to
# re-run. Reflashing is a ~10-minute non-event.
#
#   sudo OTTO_URL=https://your-kiosk ./provision-otto.sh   # core kiosk setup, the first time
#   sudo ./provision-otto.sh                 # again: safe, and keeps the address
#   sudo ./provision-otto.sh --enable-overlay   # ALSO make rootfs read-only (advanced)
#   sudo --preserve-env=SSH_CONNECTION ./provision-otto.sh --lock-ssh # from the administrator’s key-authenticated session
#   sudo ./provision-otto.sh --tailscale        # ALSO install Tailscale (then `sudo tailscale up`)
#
# Target: Pi 5 (8GB) preferred, Pi 4 works; Bookworm 64-bit Lite; the panel is a
# Waveshare 18.5" 1920x1080 (HDMI). Run the diagnostics it prints and adapt if the
# board/OS differs.
set -euo pipefail

# ---------------------------------------------------------------------------
# Where the kiosk's page is. A second run keeps the address of the first.
OTTO_URL="${OTTO_URL:-$(sed -n 's/^OTTO_URL=//p' /etc/otto/kiosk.env 2>/dev/null || true)}"
case "$OTTO_URL" in
  https://*) ;;
  *) echo "Set OTTO_URL to the https address of your kiosk's page: sudo OTTO_URL=https://… $0" >&2; exit 2 ;;
esac
OTTO_USER="otto"
# The Chromium profile holds the kiosk's enrollment (Firebase Auth's IndexedDB and the resume secret in
# localStorage). It must survive reboots, power cuts and crashes, or a parent has to type a setup code
# again. With --enable-overlay the root filesystem (and /home) is thrown away at every boot, so the
# profile then has to live on a separate persistent mount: OTTO_DATA_DIR (default /data), which must be
# its own filesystem in /etc/fstab, not part of the root. The script refuses the overlay otherwise.
OTTO_DATA_DIR="${OTTO_DATA_DIR:-/data}"
OTTO_PROFILE_DIR="/home/${OTTO_USER}/.chromium-kiosk"
ENABLE_OVERLAY=0
LOCK_SSH=0
INSTALL_TAILSCALE=0
for arg in "$@"; do
  case "$arg" in
    --enable-overlay) ENABLE_OVERLAY=1 ;;
    --lock-ssh)       LOCK_SSH=1 ;;
    --tailscale)      INSTALL_TAILSCALE=1 ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

log()  { printf '\033[36m[otto]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[otto:warn]\033[0m %s\n' "$*"; }
die()  { printf '\033[31m[otto:err]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run as root (sudo)."

# Read-only root: the profile must be on a persistent mount, checked before anything changes.
if [ "$ENABLE_OVERLAY" -eq 1 ]; then
  findmnt --fstab --target "$OTTO_DATA_DIR" >/dev/null 2>&1 \
    && [ "$(findmnt -n -o TARGET --target "$OTTO_DATA_DIR")" != "/" ] \
    || die "--enable-overlay needs a persistent writable filesystem at $OTTO_DATA_DIR (its own /etc/fstab entry, not the root), or the kiosk forgets its enrollment at every reboot. Add one, or set OTTO_DATA_DIR to it."
  OTTO_PROFILE_DIR="${OTTO_DATA_DIR}/chromium-kiosk"
fi

if [ "$LOCK_SSH" -eq 1 ]; then
  source "$(dirname -- "${BASH_SOURCE[0]}")/lock-ssh.sh"
  SSH_RECOVERY_CONTEXT=$(otto_ssh_recovery_context "${SUDO_USER:-}" "${SSH_CONNECTION:-}") || die "SSH recovery login could not be verified."
  otto_ssh_check_service || die "Expected the standard ssh.service listener with no SSHD_OPTS overrides."
fi

# ---------------------------------------------------------------------------
# 0. Preflight diagnostics (adapt if yours differs)
log "Board:  $(tr -d '\0' < /proc/device-tree/model 2>/dev/null || echo unknown)"
log "OS:     $(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || echo unknown)"
log "Arch:   $(uname -m)   Kernel: $(uname -r)"
log "Mem:    $(free -h | awk '/Mem:/{print $2}')"
case "$(uname -m)" in
  aarch64) : ;;
  *) warn "Not aarch64 — this kit targets Bookworm 64-bit. Continuing, but reflash 64-bit if you can." ;;
esac
if ! grep -qi bookworm /etc/os-release 2>/dev/null; then
  warn "OS is not Bookworm. Pixi/Chromium GPU flags are tuned for Bookworm; verify chrome://gpu after boot."
fi

BOOT_FW=/boot/firmware/config.txt
[ -f "$BOOT_FW" ] || BOOT_FW=/boot/config.txt   # pre-Bookworm path fallback
CMDLINE=/boot/firmware/cmdline.txt
[ -f "$CMDLINE" ] || CMDLINE=/boot/cmdline.txt

# small idempotent helper: ensure "key=value" line present in a config file
ensure_line() { # <file> <exact-line>
  local f="$1" line="$2"
  grep -qxF "$line" "$f" 2>/dev/null || { echo "$line" >> "$f"; log "added to $(basename "$f"): $line"; }
}

# ---------------------------------------------------------------------------
# 1. Packages
log "Installing packages…"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends \
  cage seatd greetd \
  chromium-browser \
  fonts-noto fonts-noto-color-emoji \
  plymouth plymouth-themes \
  ddcutil unclutter-xfixes \
  zram-tools \
  || apt-get install -y --no-install-recommends cage seatd greetd chromium fonts-noto plymouth ddcutil zram-tools

# resolve the chromium binary name once (Bookworm ships chromium-browser wrapper)
CHROMIUM_BIN="$(command -v chromium-browser || command -v chromium || true)"
[ -n "$CHROMIUM_BIN" ] || die "No chromium binary found after install."
log "Chromium: $CHROMIUM_BIN"

# 2. Determinism: updates come via reflash, not unattended-upgrades
log "Disabling unattended-upgrades…"
systemctl disable --now unattended-upgrades.service 2>/dev/null || true
apt-get remove -y unattended-upgrades 2>/dev/null || true

# ---------------------------------------------------------------------------
# 3. Dedicated kiosk user
if ! id "$OTTO_USER" >/dev/null 2>&1; then
  log "Creating user '$OTTO_USER'…"
  useradd -m -s /bin/bash "$OTTO_USER"
fi
# groups needed for DRM/seat/input under cage
usermod -aG video,render,input,seat,tty,audio "$OTTO_USER" 2>/dev/null || \
  usermod -aG video,render,input,tty,audio "$OTTO_USER"
systemctl enable --now seatd.service

OLD_PROFILE_DIR="/home/${OTTO_USER}/.chromium-kiosk"
if [ "$OTTO_PROFILE_DIR" != "$OLD_PROFILE_DIR" ] && [ -d "$OLD_PROFILE_DIR" ] && [ ! -e "$OTTO_PROFILE_DIR" ]; then
  log "Moving the existing Chromium profile (and the kiosk's enrollment) to $OTTO_PROFILE_DIR…"
  cp -a "$OLD_PROFILE_DIR" "$OTTO_PROFILE_DIR"
fi
install -d -o "$OTTO_USER" -g "$OTTO_USER" "$OTTO_PROFILE_DIR"
log "Chromium profile (keeps the kiosk enrolled): $OTTO_PROFILE_DIR"

# ---------------------------------------------------------------------------
# 4. Kiosk env + session launcher
install -d /etc/otto
cat > /etc/otto/kiosk.env <<EOF
# Otto kiosk config. Edit + \`systemctl restart greetd\` to apply.
OTTO_URL=${OTTO_URL}
OTTO_PROFILE=${OTTO_PROFILE_DIR}
CHROMIUM_BIN=${CHROMIUM_BIN}
EOF

# An invisible cursor theme. The wall is touch-only, but cage (wlroots) still draws its pointer in
# the middle of the screen, and a touch never moves it; the page's `cursor: none` can't reach a
# pointer the compositor draws. Every cursor name in this theme is one transparent pixel, and the
# session points cage AND Chromium at it (XCURSOR_PATH holds only this theme, so even a lookup of
# "default" finds it). A plugged-in mouse still works; it's just invisible.
OTTO_CURSORS=/usr/local/share/otto-cursors
install -d "$OTTO_CURSORS/otto-invisible/cursors"
echo 'WGN1chAAAAAAAAEAAQAAAAIA/f8YAAAAHAAAACQAAAACAP3/GAAAAAEAAAABAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAA=' \
  | base64 -d > "$OTTO_CURSORS/otto-invisible/cursors/default"
for name in left_ptr arrow top_left_arrow pointer hand hand1 hand2 text xterm crosshair cross \
  grab grabbing openhand closedhand move fleur all-scroll not-allowed no-drop wait watch progress \
  left_ptr_watch help question_arrow col-resize row-resize ew-resize ns-resize nesw-resize \
  nwse-resize n-resize s-resize e-resize w-resize ne-resize nw-resize se-resize sw-resize \
  sb_h_double_arrow sb_v_double_arrow context-menu cell vertical-text alias copy zoom-in zoom-out \
  dnd-move dnd-copy dnd-none; do
  ln -sf default "$OTTO_CURSORS/otto-invisible/cursors/$name"
done
printf '[Icon Theme]\nName=otto-invisible\n' > "$OTTO_CURSORS/otto-invisible/index.theme"
ln -sfn otto-invisible "$OTTO_CURSORS/default"

# The page the session opens first (see the launcher): it waits for the hosted app, on screen.
install -d /usr/local/share/otto
cat > /usr/local/share/otto/connecting.html <<'PAGE'
<!doctype html>
<html><head><meta charset="utf-8"><title>Otto</title>
<style>html,body{margin:0;height:100%;background:#101827;color:#f8fafc;font:600 2.2rem system-ui,sans-serif;cursor:none}
body{display:grid;place-items:center}small{display:block;margin-top:1rem;font-weight:400;font-size:1.1rem;opacity:.7;text-align:center}</style>
</head><body><div>Connecting to Otto…<small id="s">Waiting for the network.</small></div>
<script>
// Move to the app once Hosting answers 2xx. /health.txt is served CORS-open (firebase.json), so the
// status is readable from this file page; a 5xx keeps waiting instead of opening Chromium's error page.
// If that check can't work at all (no CORS header yet) while the browser says it is online, go anyway
// after ~10 minutes, which is what happened before this page existed.
var target = decodeURIComponent(location.hash.slice(1)), tries = 0;
function go() { location.replace(target); }
function check() {
  tries++;
  fetch(new URL('/health.txt', target).href, { cache: 'no-store' }).then(function (r) {
    if (r.ok) go(); else retry('The app answered ' + r.status + '.');
  }, function () { retry('Waiting for the network.'); });
}
function retry(why) {
  document.getElementById('s').textContent = why + ' Tried ' + tries + ' times.';
  if (tries >= 200 && navigator.onLine) go(); else setTimeout(check, 3000);
}
if (/^https:\/\//.test(target)) check();
</script></body></html>
PAGE
chmod 644 /usr/local/share/otto/connecting.html

cat > /usr/local/bin/otto-kiosk <<'LAUNCH'
#!/bin/sh
# Otto kiosk session: cage (Wayland compositor) → Chromium in kiosk/app mode.
set -eu
. /etc/otto/kiosk.env
export MOZ_ENABLE_WAYLAND=1
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
mkdir -p "$XDG_RUNTIME_DIR" 2>/dev/null || true
# Touch-only wall: hide the compositor's parked pointer (the invisible theme installed above).
export XCURSOR_PATH=/usr/local/share/otto-cursors
export XCURSOR_THEME=otto-invisible
export XCURSOR_SIZE=24

# Open a local "Connecting to Otto…" page first, not the hosted app. After a reboot or power cut Wi-Fi
# often comes up after this session starts, and Chromium would otherwise sit on its own error page
# (index.html is no-cache, so there is no offline copy). The page checks Hosting's /health.txt every
# 3 seconds and moves to the app on a 2xx, so the screen always says what it is doing. The kiosk's enrollment is
# kept either way; this only gets the app on screen.
START_URL="file:///usr/local/share/otto/connecting.html#${OTTO_URL}"

# cage runs one app fullscreen and exits when it exits (greetd relaunches → restart).
exec cage -d -- "$CHROMIUM_BIN" \
  --kiosk --app="$START_URL" \
  --ozone-platform=wayland --enable-features=UseOzonePlatform \
  --noerrdialogs --disable-infobars --disable-pinch --hide-scrollbars \
  --overscroll-history-navigation=0 \
  --password-store=basic \
  --enable-gpu-rasterization --ignore-gpu-blocklist --enable-zero-copy \
  --autoplay-policy=no-user-gesture-required \
  --disable-features=Translate --disable-session-crashed-bubble \
  --disable-component-update --check-for-update-interval=31536000 \
  --user-data-dir="$OTTO_PROFILE"
LAUNCH
chmod +x /usr/local/bin/otto-kiosk

# ---------------------------------------------------------------------------
# 5. greetd auto-login → the kiosk session (Restart handled by greetd relaunch)
install -d /etc/greetd
cat > /etc/greetd/config.toml <<EOF
[terminal]
vt = 1

[default_session]
command = "/usr/local/bin/otto-kiosk"
user = "${OTTO_USER}"
EOF
# make greetd the display manager + robust to crashes
systemctl disable lightdm gdm3 2>/dev/null || true
systemctl enable greetd.service
# Lite boots to multi-user.target, so the display-manager (greetd) is never pulled in and
# the Pi drops to a console login instead of the kiosk. Boot to graphical so greetd runs.
systemctl set-default graphical.target
mkdir -p /etc/systemd/system/greetd.service.d
cat > /etc/systemd/system/greetd.service.d/restart.conf <<'EOF'
[Service]
Restart=always
RestartSec=3
EOF

# WiFi reliability: disable power-save. Some USB WiFi adapters power-save so aggressively
# they answer ARP but drop inbound ping/SSH ("shows up but won't respond"). Persistent
# via NetworkManager (2 = disable); harmless on onboard WiFi.
mkdir -p /etc/NetworkManager/conf.d
cat > /etc/NetworkManager/conf.d/99-wifi-powersave-off.conf <<'EOF'
[connection]
wifi.powersave = 2
EOF

# ---------------------------------------------------------------------------
# 6. Hardware watchdog: bcm2835_wdt + systemd RuntimeWatchdog
log "Enabling hardware watchdog…"
ensure_line "$BOOT_FW" "dtparam=watchdog=on"
mkdir -p /etc/systemd/system.conf.d
cat > /etc/systemd/system.conf.d/otto-watchdog.conf <<'EOF'
[Manager]
RuntimeWatchdogSec=15
RebootWatchdogSec=2min
EOF

# 7. Nightly reboot 03:00
cat > /etc/systemd/system/otto-nightly-reboot.service <<'EOF'
[Unit]
Description=Otto nightly reboot
[Service]
Type=oneshot
ExecStart=/sbin/shutdown -r now "Otto nightly reboot"
EOF
cat > /etc/systemd/system/otto-nightly-reboot.timer <<'EOF'
[Unit]
Description=Otto nightly reboot at 03:00
[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=false
[Install]
WantedBy=timers.target
EOF
systemctl enable otto-nightly-reboot.timer

# ---------------------------------------------------------------------------
# 8. Board tweaks: no screen blanking, drop unused radios/audio, zram swap
log "Applying display + power tweaks…"
ensure_line "$BOOT_FW" "dtoverlay=disable-bt"
ensure_line "$BOOT_FW" "dtparam=audio=off"
# kill console blanking on the framebuffer
if [ -f "$CMDLINE" ] && ! grep -q "consoleblank=0" "$CMDLINE"; then
  sed -i 's/$/ consoleblank=0/' "$CMDLINE"; log "cmdline: consoleblank=0"
fi
# zram swap (zram-tools): modest, helps under memory pressure
if [ -f /etc/default/zramswap ]; then
  sed -i 's/^#\?PERCENT=.*/PERCENT=50/' /etc/default/zramswap 2>/dev/null || true
  systemctl enable --now zramswap.service 2>/dev/null || true
fi

# 8b. Audio route (the wake-up alarm's music). Pi 5 has no headphone jack and the stack is bare
#     ALSA, whose default is card 0 — usually the EMPTY HDMI port. At every boot, point ALSA's
#     default at a USB audio device if one is plugged in, else at the HDMI port with a monitor
#     (the Waveshare panel's headphone-out). Re-evaluated each boot and on every sound-card plug/unplug (udev).
log "Installing the audio route…"
cat > /usr/local/bin/otto-audio-route <<'AUD'
#!/bin/sh
# otto-audio-route — write /etc/asound.conf: USB audio first, else the HDMI port with a monitor.
set -eu
pick=""; kind=""
for d in /proc/asound/card[0-9]*; do
  [ -e "$d/usbid" ] && { pick=$(cat "$d/id"); kind=usb; break; }
done
if [ -z "$pick" ]; then
  for d in /proc/asound/card[0-9]*; do
    for e in "$d"/eld*; do
      [ -e "$e" ] || continue
      if grep -Eq '^monitor_name[[:space:]]+[^[:space:]]' "$e"; then pick=$(cat "$d/id"); kind=hdmi; break 2; fi
    done
  done
fi
[ -n "$pick" ] || { echo "otto-audio-route: no USB audio and no HDMI monitor with audio" >&2; exit 0; }
if [ "$kind" = usb ]; then slave="hw:CARD=$pick,DEV=0"; else slave="hdmi:CARD=$pick,DEV=0"; fi
cat > /etc/asound.conf <<CONF
# written by otto-audio-route at boot ($kind)
pcm.!default { type plug; slave.pcm "$slave" }
ctl.!default { type hw; card $pick }
CONF
echo "otto-audio-route: default -> $slave"
AUD
chmod +x /usr/local/bin/otto-audio-route
cat > /etc/systemd/system/otto-audio-route.service <<'UNIT'
[Unit]
Description=Otto: route ALSA default output (USB speaker, else HDMI monitor)
After=sound.target systemd-udev-settle.service
Before=greetd.service
[Service]
Type=oneshot
ExecStart=/usr/local/bin/otto-audio-route
[Install]
WantedBy=multi-user.target
UNIT
systemctl enable otto-audio-route.service
# Hot-plug: a speaker plugged in (or swapped) after boot re-routes at once. New audio streams pick
# up the rewritten /etc/asound.conf (alsa-lib reloads it when it changes), so no reboot is needed.
cat > /etc/udev/rules.d/90-otto-audio-route.rules <<'UDEV'
ACTION=="add", SUBSYSTEM=="sound", KERNEL=="card[0-9]*", RUN+="/usr/local/bin/otto-audio-route"
ACTION=="remove", SUBSYSTEM=="sound", KERNEL=="card[0-9]*", RUN+="/usr/local/bin/otto-audio-route"
UDEV
udevadm control --reload-rules 2>/dev/null || true
/usr/local/bin/otto-audio-route || warn "audio route: nothing to route yet (plug in speakers; it re-routes on plug-in)"

# 9. Brightness schedule. Waveshare 18.5" is HDMI — try DDC/CI (ddcutil);
#    if the panel has no DDC, brightness is a hardware control (no-op here).
install -d /etc/otto
cat > /usr/local/bin/otto-brightness <<'BR'
#!/bin/sh
# otto-brightness <0-100>  — best-effort: sysfs backlight, else DDC/CI.
set -eu
LEVEL="${1:-100}"
for bl in /sys/class/backlight/*/; do
  [ -e "$bl/max_brightness" ] || continue
  max=$(cat "$bl/max_brightness")
  printf '%s' "$(( max * LEVEL / 100 ))" > "$bl/brightness" 2>/dev/null && exit 0
done
command -v ddcutil >/dev/null 2>&1 && ddcutil --noverify setvcp 10 "$LEVEL" >/dev/null 2>&1 || true
BR
chmod +x /usr/local/bin/otto-brightness
for when in "day 07:00 100" "night 20:30 25"; do
  set -- $when; name="$1"; time="$2"; pct="$3"
  cat > "/etc/systemd/system/otto-brightness-${name}.service" <<EOF
[Unit]
Description=Otto brightness ${name}
[Service]
Type=oneshot
ExecStart=/usr/local/bin/otto-brightness ${pct}
EOF
  cat > "/etc/systemd/system/otto-brightness-${name}.timer" <<EOF
[Unit]
Description=Otto brightness ${name} at ${time}
[Timer]
OnCalendar=*-*-* ${time}:00
Persistent=true
[Install]
WantedBy=timers.target
EOF
  systemctl enable "otto-brightness-${name}.timer"
done

# ---------------------------------------------------------------------------
# 10. Boot splash (Otto) — install the plymouth theme if present next to this script
SPLASH_SRC="$(dirname "$(readlink -f "$0")")/boot-splash"
if [ -d "$SPLASH_SRC" ] && [ -f "$SPLASH_SRC/otto.plymouth" ]; then
  log "Installing Otto boot splash…"
  install -d /usr/share/plymouth/themes/otto
  cp -r "$SPLASH_SRC"/* /usr/share/plymouth/themes/otto/
  plymouth-set-default-theme -R otto 2>/dev/null || warn "Could not set plymouth theme; check manually."
  ensure_line "$CMDLINE" "" 2>/dev/null || true
else
  warn "No boot-splash/otto.plymouth found — skipping custom splash (see pi/boot-splash/README)."
fi

# ---------------------------------------------------------------------------
# 11. Optional: Tailscale for remote admin
if [ "$INSTALL_TAILSCALE" -eq 1 ]; then
  log "Installing Tailscale…"
  curl -fsSL https://tailscale.com/install.sh | sh
  warn "Run: sudo tailscale up   (interactive auth — do this once)."
fi

# 12. Optional: lock SSH to key-only after verifying the administrator can reconnect.
if [ "$LOCK_SSH" -eq 1 ]; then
  log "Validating and installing key-only SSH authentication…"
  otto_ssh_install_policy /etc/ssh/sshd_config /usr/sbin/sshd "$SSH_RECOVERY_CONTEXT" systemctl reload ssh.service \
    || die "SSH policy change failed. Keep your recovery session open."
  log "Key-only SSH policy validated. Keep the current session open and verify a new key-only login."
fi

# ---------------------------------------------------------------------------
# 13. Optional: read-only rootfs / overlayfs (ADVANCED — can brick if wrong).
#     Power loss can never corrupt the system; reboot returns to known-good.
if [ "$ENABLE_OVERLAY" -eq 1 ]; then
  log "Enabling overlayfs (read-only rootfs). The Chromium profile is on $OTTO_DATA_DIR, which persists."
  warn "After the reboot, check /proc/mounts: $OTTO_DATA_DIR must be its own read-write mount, not an overlay."
  warn "If overlayroot overlays it, the kiosk forgets its enrollment at every boot."
  if command -v raspi-config >/dev/null 2>&1; then
    raspi-config nonint enable_overlayfs 2>/dev/null || raspi-config nonint do_overlayfs 0 2>/dev/null || \
      warn "raspi-config overlay toggle not available on this image — enable via 'sudo raspi-config' → Performance."
  else
    warn "raspi-config not present — enable overlay manually."
  fi
fi

systemctl daemon-reload
log "Done. Review the diagnostics above, then reboot: sudo reboot"
log "Acceptance: power-pull mid-write x3 → boots to Home < 60s, no fsck/dialogs;"
log "verify chrome://gpu shows hardware-accelerated WebGL2 + rasterization on-device."
