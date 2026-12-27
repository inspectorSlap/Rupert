#!/bin/sh
# The recipe service's code on the Pi, as root: install.sh STAGE LABEL (tools/ops/refresh-pi-recipes.sh
# sends both). Makes the user, the directories and the unit the first time; afterwards replaces the
# code, keeps the one before, and puts it back by itself when the service does not come up with the
# new one. It never touches the recipes themselves. No gateway is touched.
#
# Undo: sh /opt/rupert-recipes/before-LABEL/restore.sh (the code before this one; after the first
# install: the service, its code and its unit are gone again, the recipes stay).
# For tests: ROOT stands for /.
set -eu
[ $# = 2 ] || { echo 'usage: install.sh STAGE LABEL' >&2; exit 2; }
stage=$1; label=$2; root=${ROOT:-}
case "$label" in *[!A-Za-z0-9._-]*|'') echo 'the label is one plain word' >&2; exit 2 ;; esac
[ "$(id -u)" = 0 ] || { echo 'run as root' >&2; exit 1; }
cd "$stage"; sha256sum -c --quiet SHA256SUMS
home=$root/opt/rupert-recipes; unit=$root/etc/systemd/system/rupert-recipes.service; tmp=$root/etc/tmpfiles.d/rupert-recipes.conf
[ ! -L "$home" ] || { echo 'its directory is a link' >&2; exit 1; }
PYTHONDONTWRITEBYTECODE=1 python3 -c 'import recipes.service' || { echo 'the new code does not load here: nothing changed' >&2; exit 1; }
# The gateways' group, which may open the socket: raspberrypi's, or where there is none the group of the account they run as.
group=raspberrypi
if ! getent group "$group" >/dev/null; then
  account=$(systemctl show rupert-gateway -p User --value 2>/dev/null) || account=
  group=$([ -z "$account" ] || id -gn "$account" 2>/dev/null) || group=
fi
case "$group" in ''|root|*[!a-z0-9_-]*) echo "the gateways' group is missing: nothing changed" >&2; exit 1 ;; esac
back=$home/before-$label
[ ! -e "$back" ] || { echo "already installed as $label" >&2; exit 1; }
getent passwd rupert-recipes >/dev/null || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin rupert-recipes
install -d -o root -g root -m755 "$home"
install -d -o root -g root -m700 "$back"
first=yes
if [ -d "$home/recipes" ]; then
  first=no; cp -a "$home/recipes" "$back/recipes"; cp -p "$unit" "$back/unit"; cp -p "$tmp" "$back/tmpfiles"
fi
cat > "$back/restore.sh" <<'RESTORE'
#!/bin/sh
set -eu
root=${ROOT:-}; back=$(cd "$(dirname "$0")" && pwd); home=$root/opt/rupert-recipes
unit=$root/etc/systemd/system/rupert-recipes.service; tmp=$root/etc/tmpfiles.d/rupert-recipes.conf
case "$back" in "$home"/before-*) ;; *) echo 'not a backup of the recipe service' >&2; exit 1 ;; esac
systemctl stop rupert-recipes || true
rm -rf "$home/recipes"
if [ -d "$back/recipes" ]; then
  cp -a "$back/recipes" "$home/recipes"; cp -p "$back/unit" "$unit"; cp -p "$back/tmpfiles" "$tmp"
  systemctl daemon-reload; systemctl start rupert-recipes
  echo 'the recipe service is the one before again'
else
  systemctl disable rupert-recipes 2>/dev/null || true
  rm -f "$unit" "$tmp"; systemctl daemon-reload
  echo 'the recipe service is gone; /var/lib/rupert-recipes, the recipes, were left'
fi
RESTORE
put() {
  rm -rf "$home/recipes.new"; install -d -o root -g root -m755 "$home/recipes.new"
  (cd recipes && find . -name '*.py' -o -name page.html) | while read -r f; do install -o root -g root -m644 "recipes/$f" "$home/recipes.new/$f"; done
  rm -rf "$home/recipes"; mv "$home/recipes.new" "$home/recipes"
  install -o root -g root -m644 rupert-recipes.service "$unit"; sed "s/ raspberrypi -\$/ $group -/" rupert-recipes.tmpfiles > "$tmp.new"; install -o root -g root -m644 "$tmp.new" "$tmp"; rm -f "$tmp.new"
  systemd-tmpfiles --create "$tmp"
  systemctl daemon-reload; systemctl enable --quiet rupert-recipes; systemctl restart rupert-recipes
}
put || { sh "$back/restore.sh"; echo 'NOT KEPT: it could not be put in place' >&2; exit 1; }
# Up for 20 seconds without a restart, or the one before comes back.
sleep "${WATCH:-20}"
if [ "$(systemctl show rupert-recipes -p ActiveState --value)" = active ] && [ "$(systemctl show rupert-recipes -p NRestarts --value)" = 0 ] && [ -S "$root/run/rupert-recipes/recipes.sock" ]; then
  echo "KEPT. running (first: $first). Undo: sh $back/restore.sh"
else
  sh "$back/restore.sh"; echo 'NOT KEPT: it did not stay up' >&2; exit 1
fi
