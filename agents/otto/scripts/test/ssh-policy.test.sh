#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
source pi/lock-ssh.sh
SSHD=$(command -v sshd)
fixtures=$(mktemp -d "${TMPDIR:-/tmp}/otto-ssh-test.XXXXXX")
trap 'rm -rf -- "$fixtures"' EXIT
ssh-keygen -q -t ed25519 -N '' -f "$fixtures/host-key"
config="$fixtures/sshd_config"
include="$fixtures/custom.conf"
validation='user=fixture,host=192.0.2.1,addr=192.0.2.1,laddr=192.0.2.2,lport=22'
reload="$fixtures/reloads"
touch "$reload"
fake_reload() { echo reloaded >> "$reload"; }
fail_first_reload() {
  if [[ ! -s "$reload" ]]; then echo failed >> "$reload"; return 1; fi
  fake_reload
}
fresh() {
  printf 'HostKey %s\n%s\n' "$fixtures/host-key" "${1:-}" > "$config"
  cp "$config" "$fixtures/original.conf"
  : > "$reload"
}
assert_untouched() { cmp "$config" "$fixtures/original.conf"; [[ ! -s "$reload" ]]; }

# A regular global Include and whitespace cannot outrank the managed block.
printf '  PasswordAuthentication yes\nChallengeResponseAuthentication yes\n' > "$include"
fresh "  Include $include"
otto_ssh_install_policy "$config" "$SSHD" "$validation" fake_reload
otto_ssh_validate_policy "$config" "$SSHD" "$validation"
[[ $(wc -l < "$reload" | tr -d ' ') == 1 ]]
otto_ssh_install_policy "$config" "$SSHD" "$validation" fake_reload
[[ $(wc -l < "$reload" | tr -d ' ') == 1 ]]

# Applies even with no original directives. An unrelated Match is preserved.
fresh $'Match User unrelated\n  X11Forwarding no'
otto_ssh_install_policy "$config" "$SSHD" "$validation" fake_reload
otto_ssh_validate_policy "$config" "$SSHD" "$validation"
grep -Fxq '  X11Forwarding no' "$config"

# A child's final Match does not carry back to the parent or to sibling files.
printf 'Match User unrelated\n  X11Forwarding no\n' > "$include"
sibling="$fixtures/sibling.conf"
printf 'PasswordAuthentication yes\n' > "$sibling"
fresh "$(printf 'Include %s %s\nKbdInteractiveAuthentication yes' "$include" "$sibling")"
otto_ssh_install_policy "$config" "$SSHD" "$validation" fake_reload
otto_ssh_validate_policy "$config" "$SSHD" "${validation/user=fixture/user=unrelated}"

# Both an applicable Match and a different account's nested Include fail closed.
fresh $'Match User fixture\n  PasswordAuthentication yes'
if otto_ssh_install_policy "$config" "$SSHD" "$validation" fake_reload; then exit 1; fi
assert_untouched
printf '  ChallengeResponseAuthentication yes\n' > "$include"
fresh "$(printf 'Match User unrelated\n    Include %s' "$include")"
if otto_ssh_install_policy "$config" "$SSHD" "$validation" fake_reload; then exit 1; fi
assert_untouched

fresh 'UnknownDirective yes'
if otto_ssh_install_policy "$config" "$SSHD" "$validation" fake_reload; then exit 1; fi
assert_untouched

fresh
if otto_ssh_install_policy "$config" "$SSHD" "$validation" fail_first_reload; then exit 1; fi
cmp "$config" "$fixtures/original.conf"
[[ $(cat "$reload") == $'failed\nreloaded' ]]

journalctl() { printf '%s\n' "$fixture_journal"; }
fixture_journal='Accepted password for fixture from 192.0.2.1 port 52100 ssh2'
if otto_ssh_recovery_context fixture '192.0.2.1 52100 192.0.2.2 22'; then exit 1; fi
fixture_journal='Accepted publickey for someone-else from 192.0.2.1 port 52100 ssh2: fixture'
if otto_ssh_recovery_context fixture '192.0.2.1 52100 192.0.2.2 22'; then exit 1; fi
fixture_journal='Accepted publickey for fixture from 192.0.2.1 port 52100 ssh2: fixture'
if otto_ssh_recovery_context fixture '192.0.2.1 52101 192.0.2.2 22'; then exit 1; fi
[[ $(otto_ssh_recovery_context fixture '192.0.2.1 52100 192.0.2.2 22') == "$validation" ]]
otto_ssh_default_listener '/usr/sbin/sshd -D '
otto_ssh_default_listener 'sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups '
if otto_ssh_default_listener 'sshd: /usr/sbin/sshd -D -f /other/sshd_config [listener] 0 of 10-100 startups '; then exit 1; fi
if otto_ssh_default_listener 'sshd: /usr/sbin/sshd -D -o PasswordAuthentication=yes [listener] 0 of 10-100 startups '; then exit 1; fi
echo 'SSH policy fixtures passed.'
