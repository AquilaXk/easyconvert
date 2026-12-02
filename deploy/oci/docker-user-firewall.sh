#!/usr/bin/env bash
# Configures host DOCKER-USER iptables rules for the shared OCI host (docs/deploy-oci.md).
#
# Rules enforced:
#   1. Drop all container traffic to OCI instance metadata service (169.254.169.254/32).
#   2. Allow return traffic (ESTABLISHED,RELATED) before cross-bridge blocks.
#   3. Block EasyConvert egress subnet traffic from crossing into sibling service Docker bridges
#      or private RFC1918/link-local host targets while permitting public internet egress.
#
# Usage (run as root on the OCI host):
#   sudo bash deploy/oci/docker-user-firewall.sh --check
#   sudo bash deploy/oci/docker-user-firewall.sh --apply
#
# Environment overrides:
#   EASYCONVERT_EGRESS_SUBNET  default 172.30.240.0/24 (matches docker-compose.prod.yml)
#   SIBLING_BRIDGES_CIDRS      space-separated private CIDRs to block from EasyConvert egress
#                              (default "172.16.0.0/12 10.0.0.0/8 192.168.0.0/16 169.254.0.0/16")
set -euo pipefail

MODE="${1:---check}"
EGRESS_SUBNET="${EASYCONVERT_EGRESS_SUBNET:-172.30.240.0/24}"
SIBLING_CIDRS="${SIBLING_BRIDGES_CIDRS:-172.16.0.0/12 10.0.0.0/8 192.168.0.0/16 169.254.0.0/16}"
IMDS_CIDR="169.254.169.254/32"

usage() {
  printf 'usage: %s [--check | --apply]\n' "$0" >&2
  exit 2
}

case "$MODE" in
  --check|--apply) ;;
  *) usage ;;
esac

command -v iptables >/dev/null 2>&1 || { echo "docker-user-firewall: iptables not found" >&2; exit 1; }

# Order matters in DOCKER-USER (top to bottom before the final RETURN):
#   1. Drop OCI IMDS for every container on every bridge (unconditional).
#   2. Accept ESTABLISHED,RELATED return traffic so replies to host/internet connections pass.
#   3. Drop new connections originating from EasyConvert's egress subnet toward RFC1918/link-local sibling bridges.
desired_rules() {
  printf '%s\n' "-d ${IMDS_CIDR} -m comment --comment easyconvert-block-imds -j DROP"
  printf '%s\n' "-s ${EGRESS_SUBNET} -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment easyconvert-egress-return -j RETURN"
  local cidr
  for cidr in $SIBLING_CIDRS; do
    printf '%s\n' "-s ${EGRESS_SUBNET} -d ${cidr} -m comment --comment easyconvert-block-sibling -j DROP"
  done
}

missing=0
pos=1
while IFS= read -r rule; do
  # shellcheck disable=SC2086
  if iptables -C DOCKER-USER $rule 2>/dev/null; then
    echo "ok: DOCKER-USER $rule"
  elif [ "$MODE" = "--apply" ]; then
    # shellcheck disable=SC2086
    iptables -I DOCKER-USER "$pos" $rule
    echo "applied: DOCKER-USER [$pos] $rule"
  else
    echo "missing: DOCKER-USER $rule" >&2
    missing=$((missing + 1))
  fi
  pos=$((pos + 1))
done < <(desired_rules)

if [ "$MODE" = "--check" ] && [ "$missing" -ne 0 ]; then
  echo "docker-user-firewall: $missing required rule(s) missing; run with --apply as root and persist via netfilter-persistent save" >&2
  exit 1
fi
