#!/usr/bin/env bash
# M1 baseline experiment: container start cost, memory.peak baseline, CPU pinning.
# Usage: experiments/m1-baseline/run.sh [repetitions]
set -euo pipefail
N="${1:-30}"
SPIN=300000000
IMAGE=codearbiter/m1-baseline-probe
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
cleanup() {
  docker ps -aq --filter label=codearbiter.experiment=m1 | xargs -r docker rm -f >/dev/null
  docker rmi -f "$IMAGE" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

gcc -O2 -static -o "$WORK/probe" "$HERE/probe.c"
printf 'FROM scratch\nCOPY probe /probe\nENTRYPOINT ["/probe"]\n' > "$WORK/Dockerfile"
docker build -q -t "$IMAGE" "$WORK" >/dev/null

FLAGS=(--label codearbiter.experiment=m1 --network=none --user 10001:10001
  --cap-drop=ALL --security-opt=no-new-privileges --read-only
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m --cpus=1 --pids-limit 64
  --ipc=none --log-driver=none)

# Summarise one number per line as: n min median p95 max
stats() {
  sort -n | awk '{a[NR]=$1} END {m=(NR%2)?a[(NR+1)/2]:(a[NR/2]+a[NR/2+1])/2;
    p=int(NR*0.95+0.999999); if(p>NR)p=NR;
    printf "n=%d min=%s median=%s p95=%s max=%s\n",NR,a[1],m,a[p],a[NR]}'
}
probe() { # probe "<docker flags>" args...
  local extra="$1"; shift
  # shellcheck disable=SC2086
  docker run --rm "${FLAGS[@]}" $extra "$IMAGE" "$@"
}

echo "== environment"
date -Is; uname -r
lscpu | sed -n 's/^Model name: */cpu: /p'
echo "docker: $(docker version --format '{{.Server.Version}}')"
echo "governor: $(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor)"
echo "ac online: $(cat /sys/class/power_supply/A*/online 2>/dev/null || echo unknown)"
echo "loadavg: $(cat /proc/loadavg)"

echo "== container lifecycle, ms (docker CLI, probe exits at once)"
: > "$WORK/create"; : > "$WORK/start"; : > "$WORK/rm"; : > "$WORK/total"
for _ in $(seq "$N"); do
  t0=$(date +%s%N)
  id=$(docker create "${FLAGS[@]}" --memory=256m --memory-swap=256m "$IMAGE" baseline)
  t1=$(date +%s%N)
  docker start -a "$id" >/dev/null
  t2=$(date +%s%N)
  docker rm -f "$id" >/dev/null
  t3=$(date +%s%N)
  echo $(((t1-t0)/1000000)) >> "$WORK/create"
  echo $(((t2-t1)/1000000)) >> "$WORK/start"
  echo $(((t3-t2)/1000000)) >> "$WORK/rm"
  echo $(((t3-t0)/1000000)) >> "$WORK/total"
done
for step in create start rm total; do echo "$step: $(stats < "$WORK/$step")"; done

echo "== memory at PID 1 entry, KiB"
for mem in 16 64 256; do
  : > "$WORK/mem"
  for _ in $(seq "$N"); do probe "--memory=${mem}m --memory-swap=${mem}m" baseline >> "$WORK/mem"; done
  echo "limit ${mem}MiB peak:    $(awk '{print int($1/1024)}' "$WORK/mem" | stats)"
  echo "limit ${mem}MiB current: $(awk '{print int($2/1024)}' "$WORK/mem" | stats)"
done

echo "== final memory.peak minus bytes touched, KiB (limit 256MiB)"
for mb in 1 4 8 16 64 128; do
  : > "$WORK/mem"
  for _ in $(seq "$N"); do probe "--memory=256m --memory-swap=256m" alloc "$mb" >> "$WORK/mem"; done
  echo "touched ${mb}MiB: $(awk -v b="$mb" '{print int($3/1024)-b*1024}' "$WORK/mem" | stats)"
done

echo "== fixed work ($SPIN xorshift rounds), cgroup CPU ms"
for cpus in none 0 4 0-11 12 12-15; do
  pin=""; [ "$cpus" = none ] || pin="--cpuset-cpus=$cpus"
  : > "$WORK/cpu"
  for _ in $(seq "$N"); do probe "--memory=64m --memory-swap=64m $pin" spin "$SPIN" >> "$WORK/cpu"; done
  echo "cpuset $cpus: $(awk '{printf "%.1f\n", $4/1000}' "$WORK/cpu" | stats)"
done
