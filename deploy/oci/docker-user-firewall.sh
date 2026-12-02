#!/usr/bin/env bash
# Configures host DOCKER-USER iptables rules for the shared OCI host (docs/deploy-oci.md).
#
# Rules enforced (in strict top-to-bottom order before any trailing RETURN):
#   1. Drop all container traffic to OCI instance metadata service (169.254.169.254/32, and IPv6
#      fd00:c1::a9fe:a9fe/128 when ip6tables DOCKER-USER is present).
#   2. Allow return traffic (ESTABLISHED,RELATED) to and from EasyConvert's egress subnet.
#   3. Block new forwarded connections between EasyConvert's egress subnet and sibling private
#      RFC1918 / link-local / CGNAT CIDRs in both directions while permitting public internet egress.
#
# Usage (run as root on the OCI host):
#   sudo bash deploy/oci/docker-user-firewall.sh --check
#   sudo bash deploy/oci/docker-user-firewall.sh --apply
#
# Environment overrides:
#   EASYCONVERT_EGRESS_SUBNET  default 172.30.240.0/24 (matches docker-compose.prod.yml)
#   SIBLING_BRIDGES_CIDRS      space-separated private CIDRs isolated from EasyConvert egress
#                              (default "172.16.0.0/12 10.0.0.0/8 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10")
set -euo pipefail

MODE="${1:---check}"
EGRESS_SUBNET="${EASYCONVERT_EGRESS_SUBNET:-172.30.240.0/24}"
SIBLING_CIDRS="${SIBLING_BRIDGES_CIDRS:-172.16.0.0/12 10.0.0.0/8 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10}"
IMDS_CIDR="169.254.169.254/32"
IMDS6_CIDR="fd00:c1::a9fe:a9fe/128"
IPT_WAIT="${IPTABLES_WAIT_SECONDS:-5}"

usage() {
  printf 'usage: %s [--check | --apply]\n' "$0" >&2
  exit 2
}

case "$MODE" in
  --check|--apply) ;;
  *) usage ;;
esac

command -v iptables >/dev/null 2>&1 || { echo "docker-user-firewall: iptables not found" >&2; exit 1; }
iptables -w "$IPT_WAIT" -S DOCKER-USER >/dev/null 2>&1 \
  || { echo "docker-user-firewall: DOCKER-USER chain does not exist (start Docker first)" >&2; exit 1; }

# Emits "<comment-tag>|<iptables rule args>" in the exact top-to-bottom enforcement order.
desired_v4_specs() {
  printf '%s|%s\n' "easyconvert-block-imds" "-d ${IMDS_CIDR} -m comment --comment easyconvert-block-imds -j DROP"
  printf '%s|%s\n' "easyconvert-egress-return-out" "-s ${EGRESS_SUBNET} -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment easyconvert-egress-return-out -j RETURN"
  printf '%s|%s\n' "easyconvert-egress-return-in" "-d ${EGRESS_SUBNET} -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment easyconvert-egress-return-in -j RETURN"
  local idx=0 cidr
  for cidr in $SIBLING_CIDRS; do
    idx=$((idx + 1))
    printf '%s|%s\n' "easyconvert-block-sibling-out-${idx}" "-s ${EGRESS_SUBNET} -d ${cidr} -m comment --comment easyconvert-block-sibling-out-${idx} -j DROP"
    printf '%s|%s\n' "easyconvert-block-sibling-in-${idx}" "-s ${cidr} -d ${EGRESS_SUBNET} -m comment --comment easyconvert-block-sibling-in-${idx} -j DROP"
  done
}

# Lists 1-based rule lines of DOCKER-USER (excluding the chain declaration `-N DOCKER-USER`).
chain_rules() {
  local tool="$1"
  "$tool" -w "$IPT_WAIT" -S DOCKER-USER | grep '^-A DOCKER-USER ' || true
}

# Checks that every desired spec matches `-C`, occupies positions 1..N in exact order, and no stale easyconvert-* rules remain.
check_chain() {
  local tool="$1" specs_fn="$2" quiet="${3:-0}"
  local -a tags=() rules=() actual=()
  local line tag rule
  while IFS='|' read -r tag rule; do
    [ -n "$tag" ] || continue
    tags+=("$tag")
    rules+=("$rule")
  done < <("$specs_fn")

  while IFS= read -r line; do
    [ -n "$line" ] && actual+=("$line")
  done < <(chain_rules "$tool")

  local issues=0 i total="${#tags[@]}"
  for ((i = 0; i < total; i++)); do
    tag="${tags[$i]}"
    rule="${rules[$i]}"
    # shellcheck disable=SC2086
    if ! "$tool" -w "$IPT_WAIT" -C DOCKER-USER $rule 2>/dev/null; then
      [ "$quiet" -eq 1 ] || echo "missing: $tool DOCKER-USER $rule" >&2
      issues=$((issues + 1))
      continue
    fi
    if [ "$i" -ge "${#actual[@]}" ] || [[ "${actual[$i]}" != *"--comment ${tag}"* && "${actual[$i]}" != *"--comment \"${tag}\""* ]]; then
      [ "$quiet" -eq 1 ] || echo "misordered: $tool DOCKER-USER expected [$((i + 1))] ${tag}" >&2
      issues=$((issues + 1))
      continue
    fi
    [ "$quiet" -eq 1 ] || echo "ok: $tool DOCKER-USER [$((i + 1))] $rule"
  done

  # Fail closed if stale easyconvert-* rules linger below the desired prefix.
  local j
  for ((j = total; j < ${#actual[@]}; j++)); do
    if [[ "${actual[$j]}" == *"--comment easyconvert-"* || "${actual[$j]}" == *"--comment \"easyconvert-"* ]]; then
      [ "$quiet" -eq 1 ] || echo "stale: $tool DOCKER-USER [$((j + 1))] ${actual[$j]}" >&2
      issues=$((issues + 1))
    fi
  done

  return "$issues"
}

# Applies desired rules without leaving an unprotected window: inserts 1..N first, then deletes old easyconvert-* rules at > N.
apply_chain() {
  local tool="$1" specs_fn="$2"
  if check_chain "$tool" "$specs_fn" 1; then
    check_chain "$tool" "$specs_fn" 0
    return 0
  fi

  local -a rules=()
  local tag rule pos=1
  while IFS='|' read -r tag rule; do
    [ -n "$tag" ] || continue
    rules+=("$rule")
    # shellcheck disable=SC2086
    "$tool" -w "$IPT_WAIT" -I DOCKER-USER "$pos" $rule
    echo "applied: $tool DOCKER-USER [$pos] $rule"
    pos=$((pos + 1))
  done < <("$specs_fn")

  local total="${#rules[@]}"
  local -a actual=()
  local line
  while IFS= read -r line; do
    [ -n "$line" ] && actual+=("$line")
  done < <(chain_rules "$tool")

  local j
  for ((j = ${#actual[@]} - 1; j >= total; j--)); do
    if [[ "${actual[$j]}" == *"--comment easyconvert-"* || "${actual[$j]}" == *"--comment \"easyconvert-"* ]]; then
      "$tool" -w "$IPT_WAIT" -D DOCKER-USER "$((j + 1))"
      echo "pruned: $tool DOCKER-USER [$((j + 1))] ${actual[$j]}"
    fi
  done
}

desired_v6_specs() {
  printf '%s|%s\n' "easyconvert-block-imds6" "-d ${IMDS6_CIDR} -m comment --comment easyconvert-block-imds6 -j DROP"
}

status=0
if [ "$MODE" = "--apply" ]; then
  apply_chain iptables desired_v4_specs
  if command -v ip6tables >/dev/null 2>&1 && ip6tables -w "$IPT_WAIT" -S DOCKER-USER >/dev/null 2>&1; then
    apply_chain ip6tables desired_v6_specs
  fi
else
  check_chain iptables desired_v4_specs 0 || status=1
  if command -v ip6tables >/dev/null 2>&1 && ip6tables -w "$IPT_WAIT" -S DOCKER-USER >/dev/null 2>&1; then
    check_chain ip6tables desired_v6_specs 0 || status=1
  fi
  if [ "$status" -ne 0 ]; then
    echo "docker-user-firewall: required DOCKER-USER rules are missing, stale, or out of order; run with --apply as root and persist via netfilter-persistent save" >&2
    exit 1
  fi
fi
