#!/bin/sh
# Host firewall for the Rupert Pi. Installed as
# /usr/local/sbin/rupert-firewall and run by rupert-firewall.service.
#
#   rupert-firewall load     build the rules from the Pi's current home-network addresses and load them
#   rupert-firewall unload   remove them (Docker's own tables are never touched)
#   rupert-firewall show     print the generated rules without loading them
#
# What it allows in:
#   - loopback, replies to connections the Pi made, Docker's bridges (containers to host), ICMP/ICMPv6
#   - mDNS (udp 5353) and DHCP client replies
#   - from the home network (its IPv4 /24 and IPv6 /64s plus link-local): SSH 22, nginx 80 and 8080
#     (PHANTOM), Home Assistant 8123, the gateways 9443-9459 (one port per room instance), VNC 5900 (IPv4 only)
#   - UDP from outside the home network on IPv4, so the doorbell call's media from Google is never
#     cut off. The router's address translation already blocks unsolicited internet traffic on IPv4,
#     so this opens nothing new.
# Everything else is refused: rejected (fast) when it comes from the home network, dropped otherwise.
# rpcbind (111) and anything not listed are no longer reachable.
# Home Assistant's port is published by Docker (DNAT to the container, the forward path), which this
# table does not filter; the 8123 rule covers Docker's userland proxy path.
set -eu
NFT=/usr/sbin/nft
TABLE=rupert_fw
IFACE=${RUPERT_FW_IFACE:-wlan0}

rules() {
  lan4=$(ip -4 route show dev "$IFACE" scope link | awk '$1 ~ /\// {print $1}' | paste -sd, -)
  lan6=$(ip -6 route show dev "$IFACE" | awk '$1 ~ /\/64$/ && $1 !~ /^fe80/ {print $1}' | paste -sd, -)
  [ -n "$lan4" ] || { echo "rupert-firewall: no IPv4 home network on $IFACE yet" >&2; exit 1; }
  lan6="fe80::/10${lan6:+,$lan6}"
  cat <<EOF
table inet $TABLE {
  set lan4 { type ipv4_addr; flags interval; elements = { $lan4 } }
  set lan6 { type ipv6_addr; flags interval; elements = { $lan6 } }
  chain input {
    type filter hook input priority filter + 10; policy drop;
    iif lo accept
    ct state established,related accept
    ct state invalid drop
    iifname { "docker0", "br-*", "veth*" } accept
    meta l4proto { icmp, ipv6-icmp } accept
    udp dport 5353 accept
    udp sport 67 udp dport 68 accept
    udp dport 546 accept
    ip saddr @lan4 tcp dport { 22, 80, 5900, 8080, 8123, 9443-9459 } accept
    ip6 saddr @lan6 tcp dport { 22, 80, 8080, 9443-9459 } accept
    ip saddr != @lan4 meta l4proto udp accept
    ip saddr @lan4 meta l4proto tcp reject with tcp reset
    ip saddr @lan4 reject
    ip6 saddr @lan6 meta l4proto tcp reject with tcp reset
    ip6 saddr @lan6 reject
  }
}
EOF
}

case "${1:-}" in
  show) rules ;;
  load)
    body=$(rules)
    # one transaction: the old table goes and the new one arrives together
    printf 'table inet %s\ndelete table inet %s\n%s\n' "$TABLE" "$TABLE" "$body" | $NFT -f -
    echo "rupert-firewall: loaded" ;;
  unload)
    $NFT list table inet $TABLE >/dev/null 2>&1 && $NFT delete table inet $TABLE
    echo "rupert-firewall: unloaded" ;;
  *) echo "usage: rupert-firewall load|unload|show" >&2; exit 2 ;;
esac
