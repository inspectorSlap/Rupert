#!/usr/bin/env bash
# Sourced by the provisioner and fixture tests. No changes happen on source.

_ot_ssh_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
_ot_ssh_policy=(
  'PubkeyAuthentication yes'
  'PasswordAuthentication no'
  'KbdInteractiveAuthentication no'
  'AuthenticationMethods publickey'
)
_ot_ssh_marker='# Otto managed key-only authentication'

otto_ssh_recovery_context() {
  local user="$1" connection="$2" client client_port server server_port extra
  read -r client client_port server server_port extra <<< "$connection"
  if [[ ! "$user" =~ ^[a-z_][a-z0-9_-]*$ || -n "$extra" ||
        ! "$client" =~ ^[0-9A-Fa-f:.]+$ || ! "$server" =~ ^[0-9A-Fa-f:.]+$ ||
        ! "$client_port" =~ ^[0-9]{1,5}$ || ! "$server_port" =~ ^[0-9]{1,5}$ ]]; then
    printf '%s\n' 'Run --lock-ssh with sudo from the intended administrator’s public-key SSH session.' >&2
    return 1
  fi
  local journal
  journal=$(journalctl --boot --since '30 minutes ago' --output cat _COMM=sshd _UID=0 + _COMM=sshd-session _UID=0) || return 1
  if ! grep -Fq "Accepted publickey for $user from $client port $client_port ssh2" <<< "$journal"; then
    printf '%s\n' 'No recent accepted public-key login matches this administrator and SSH connection. Keep recovery access and log in with a key first.' >&2
    return 1
  fi
  printf 'user=%s,host=%s,addr=%s,laddr=%s,lport=%s\n' "$user" "$client" "$client" "$server" "$server_port"
}

otto_ssh_default_listener() {
  local command_line="$1"
  case "$command_line" in
    '/usr/sbin/sshd -D '| 'sshd: /usr/sbin/sshd -D [listener]'\ *) return 0 ;;
    *) return 1 ;;
  esac
}

otto_ssh_check_service() {
  local pid command_line
  pid=$(systemctl show --property=MainPID --value ssh.service) || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  command_line=$(tr '\000' ' ' < "/proc/$pid/cmdline") || return 1
  otto_ssh_default_listener "$command_line"
}

otto_ssh_validate_policy() {
  local config="$1" sshd="$2" context="$3" effective setting
  "$sshd" -t -f "$config" || return 1
  python3 "$_ot_ssh_dir/check-ssh-match-policy.py" "$config" || return 1
  local scope
  local -a context_args=()
  for scope in global recovery; do
    if [[ "$scope" == recovery ]]; then context_args=(-C "$context"); fi
    # The empty expansion works on the Pi's Bash and older macOS test runners.
    effective=$("$sshd" -T -f "$config" ${context_args[@]+"${context_args[@]}"}) || return 1
    for setting in "${_ot_ssh_policy[@]}"; do
      if ! grep -Fqx "$(printf '%s' "$setting" | tr '[:upper:]' '[:lower:]')" <<< "$effective"; then
        printf 'SSH %s policy differs from expected: %s\n' "$scope" "$setting" >&2
        return 1
      fi
    done
  done
}

otto_ssh_install_policy() (
  local config="$1" sshd="$2" context="$3" candidate='' backup='' retain_backup=0
  shift 3
  trap '[[ -z "$candidate" ]] || rm -f -- "$candidate"; if [[ "$retain_backup" == 0 && -n "$backup" ]]; then rm -f -- "$backup"; fi' EXIT
  if [[ ! -f "$config" || -L "$config" ]]; then
    printf '%s\n' 'Expected a regular sshd_config file. No SSH policy was changed.' >&2
    return 1
  fi
  "$sshd" -t -f "$config" || return 1
  candidate=$(mktemp "${config}.otto-candidate.XXXXXX") || return 1
  cp -p -- "$config" "$candidate" || return 1
  if [[ $(head -n 1 -- "$config") == "$_ot_ssh_marker" ]] &&
     ! cmp -s <(head -n 5 -- "$config") <(printf '%s\n' "$_ot_ssh_marker" "${_ot_ssh_policy[@]}"); then
    printf '%s\n' 'The managed SSH block was edited. Review it before retrying.' >&2
    return 1
  fi
  {
    printf '%s\n' "$_ot_ssh_marker" "${_ot_ssh_policy[@]}"
    awk -v marker="$_ot_ssh_marker" 'NR == 1 && $0 == marker { managed = 1 } managed && NR <= 5 { next } { print }' "$config"
  } > "$candidate" || return 1
  otto_ssh_validate_policy "$candidate" "$sshd" "$context" || return 1
  if cmp -s -- "$config" "$candidate"; then return 0; fi
  backup=$(mktemp "${config}.otto-recovery.XXXXXX") || return 1
  cp -p -- "$config" "$backup" || return 1
  retain_backup=1
  mv -f -- "$candidate" "$config" || return 1
  if "$@"; then
    retain_backup=0
    return 0
  fi

  printf 'SSH reload failed. Restoring original configuration from %s.\n' "$backup" >&2
  if mv -f -- "$backup" "$config"; then
    retain_backup=0
    if ! "$sshd" -t -f "$config" || ! "$@"; then
      printf '%s\n' 'Original SSH file restored, but recovery reload failed. Keep the current session open and inspect ssh.service.' >&2
    fi
  else
    printf 'Could not restore the original SSH file. Keep the current session open; recovery file: %s\n' "$backup" >&2
  fi
  return 1
)
