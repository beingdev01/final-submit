#!/usr/bin/env bash
# Time to first byte on the public URL, through Cloudflare, measured with curl.
#
#   scripts/ttfb.sh [url] [samples]      default https://final-submit.codescriet.dev, 20
#
# Every sample is a fresh connection (new TCP + TLS), like a first visit. For
# each path: p50/p95 of DNS+connect+TLS, of TTFB, and of TTFB minus TLS (what
# Cloudflare + the VM take to answer), the Cloudflare colo and cache status.
# Read-only GETs; the measuring machine's own network is part of the number.
set -euo pipefail
BASE="${1:-https://final-submit.codescriet.dev}"
N="${2:-20}"
UA="final-submit-ttfb/1 (load check)"

asset="$(curl -fsS -A "$UA" "$BASE/" | grep -oE '/assets/index-[A-Za-z0-9_-]+\.js' | head -1)"
paths=(/healthz / /apply/3 "$asset" /sw.js)

pct() { sort -n | awk -v p="$1" '{a[NR]=$1} END { i=int((p/100)*NR + 0.999); if (i<1) i=1; printf "%.0f", a[i]*1000 }'; }

printf '%-34s %6s %6s %6s %6s %6s %6s  %-5s %s\n' path tls50 tls95 ttfb50 ttfb95 srv50 srv95 colo cache
for p in "${paths[@]}"; do
  tls=(); ttfb=(); srv=(); colo=''; cache=''
  for _ in $(seq "$N"); do
    out="$(curl -sS -o /dev/null -A "$UA" -D - -w 'T %{time_appconnect} %{time_starttransfer}\n' "$BASE$p")"
    read -r _ a s <<< "$(grep '^T ' <<< "$out")"
    tls+=("$a"); ttfb+=("$s"); srv+=("$(awk -v a="$a" -v s="$s" 'BEGIN { print s - a }')")
    colo="$(grep -i '^cf-ray:' <<< "$out" | tr -d '\r' | awk -F- '{print $NF}')"
    cache="$(grep -i '^cf-cache-status:' <<< "$out" | tr -d '\r' | awk '{print $2}')"
  done
  printf '%-34s %6s %6s %6s %6s %6s %6s  %-5s %s\n' "$p" \
    "$(printf '%s\n' "${tls[@]}" | pct 50)" "$(printf '%s\n' "${tls[@]}" | pct 95)" \
    "$(printf '%s\n' "${ttfb[@]}" | pct 50)" "$(printf '%s\n' "${ttfb[@]}" | pct 95)" \
    "$(printf '%s\n' "${srv[@]}" | pct 50)" "$(printf '%s\n' "${srv[@]}" | pct 95)" \
    "$colo" "${cache:--}"
done
echo "(ms; $N fresh connections per path from $(hostname); srv = TTFB minus TLS = Cloudflare edge + origin)"
