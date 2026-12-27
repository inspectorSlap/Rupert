#!/bin/sh
# Explicitly authorized resolve-only local gateway discovery on the SM-T385.
# Keeps TLS identity verification separate from unauthenticated mDNS discovery.
set -eu
[ "$(id -u)" = 0 ]
case "$(tr -d '\000' </proc/device-tree/model)" in
 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'|'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)') ;;
 *) echo 'unlisted model' >&2; exit 1 ;;
esac
iface=${1:-wlan0}
case "$iface" in ''|*[!a-zA-Z0-9_.:-]*) exit 2;; esac
connection=$(nmcli -g GENERAL.CONNECTION device show "$iface")
[ -n "$connection" ] && [ "$connection" != -- ]
mkdir -p /etc/systemd/resolved.conf.d /etc/nftables.d
rules=$(mktemp)
batch=$(mktemp)
trap 'rm -f "$rules" "$batch"' EXIT
cat > "$rules" <<RULE
table inet filter {
 chain input {
  iifname "$iface" ip daddr 224.0.0.251 ip ttl 255 udp sport 5353 udp dport 5353 @th,80,16 & 0x8000 == 0x8000 accept comment "Rupert Wi-Fi mDNS responses only"
  iifname "$iface" ip6 daddr ff02::fb ip6 hoplimit 255 udp sport 5353 udp dport 5353 @th,80,16 & 0x8000 == 0x8000 accept comment "Rupert Wi-Fi mDNS IPv6 responses only"
 }
}
RULE
# Replace only our own tagged rules, in one nft transaction.
nft -a list chain inet filter input | sed -n '/comment "Rupert Wi-Fi mDNS .*responses only"/s/.*# handle \([0-9][0-9]*\).*/delete rule inet filter input handle \1/p' > "$batch"
cat "$rules" >> "$batch"
nft -c -f "$batch"
install -m 644 "$rules" /etc/nftables.d/52_rupert_mdns.nft
nft -f "$batch"
printf '[Resolve]\nMulticastDNS=resolve\n' > /etc/systemd/resolved.conf.d/80-rupert-local-gateway.conf
nmcli connection modify "$connection" connection.mdns 1
nmcli device reapply "$iface"
systemctl restart systemd-resolved
resolvectl mdns "$iface" resolve
printf 'Local-name resolution enabled; qualify DNS and TLS before use.\n'
