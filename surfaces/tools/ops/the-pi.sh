# Sourced by the tools that send something to the Pi: P is where, as USER@HOST for ssh.
# RUPERT_PI says it, or the first line of artifacts/private/the-pi.txt (outside Git) in this folder, this checkout or the main one.
P=${RUPERT_PI:-}
if [ -z "$P" ]; then
  for f in "$PWD" "$PWD/$(git rev-parse --show-cdup)" "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/$(git rev-parse --show-prefix)"; do
    f=$f/artifacts/private/the-pi.txt
    [ ! -f "$f" ] || { P=$(head -n 1 "$f"); break; }
  done
fi
case "$P" in
  '') echo 'which Pi? Set RUPERT_PI=USER@HOST, or write that line in artifacts/private/the-pi.txt' >&2; exit 2 ;;
  -*|*[!A-Za-z0-9@._-]*) echo 'RUPERT_PI is USER@HOST for ssh' >&2; exit 2 ;;
esac
