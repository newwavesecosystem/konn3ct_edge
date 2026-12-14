#!/usr/bin/env bash
# STD-RTC v1.2 Real UDP/RTP Network Impairment Script (ANP-01 to ANP-06)
# Usage:
#   sudo ./apply-netem.sh eth0 ANP-03
#   sudo ./apply-netem.sh eth0 clear
set -euo pipefail

IFACE="${1:-eth0}"
PROFILE_ID="${2:-clear}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROFILES_FILE="${SCRIPT_DIR}/anp-profiles.json"

clear_rules() {
  tc qdisc del dev "${IFACE}" root 2>/dev/null || true
  iptables -D OUTPUT -o "${IFACE}" -p udp --dport 1024:65535 -j DROP 2>/dev/null || true
  echo "[netem-lab] Cleared tc netem and UDP firewall rules on ${IFACE}"
}

if [[ "${PROFILE_ID}" == "clear" ]]; then
  clear_rules
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "node is required to parse ${PROFILES_FILE}" >&2
  exit 1
fi

eval "$(node -e "
  const fs = require('fs');
  const data = JSON.parse(fs.readFileSync('${PROFILES_FILE}', 'utf8'));
  const p = data.profiles.find(x => x.id === '${PROFILE_ID}');
  if (!p) { console.error('Unknown profile: ${PROFILE_ID}'); process.exit(2); }
  console.log('RATE_KBPS=' + p.rateKbps);
  console.log('DELAY_MS=' + p.delayMs);
  console.log('JITTER_MS=' + p.jitterMs);
  console.log('LOSS_PCT=' + p.lossPercent);
  console.log('DUP_PCT=' + p.duplicatePercent);
  console.log('BLOCK_UDP=' + (p.blockUdp ? 'true' : 'false'));
  console.log('PROFILE_NAME=\"' + p.name + '\"');
")"

clear_rules

echo "[netem-lab] Applying ${PROFILE_ID} (${PROFILE_NAME}) on ${IFACE}: rate=${RATE_KBPS}kbit delay=${DELAY_MS}ms±${JITTER_MS}ms loss=${LOSS_PCT}% blockUdp=${BLOCK_UDP}"

tc qdisc add dev "${IFACE}" root handle 1: netem \
  delay "${DELAY_MS}ms" "${JITTER_MS}ms" distribution normal \
  loss "${LOSS_PCT}%" \
  duplicate "${DUP_PCT}%" \
  rate "${RATE_KBPS}kbit"

if [[ "${BLOCK_UDP}" == "true" ]]; then
  # Block ephemeral UDP media ports to force TURN over TCP/TLS 443
  iptables -A OUTPUT -o "${IFACE}" -p udp --dport 1024:65535 -j DROP
  echo "[netem-lab] Blocked outbound UDP 1024:65535 (TURN/TLS 443 verification mode)"
fi
