#!/usr/bin/bash
set -euo pipefail
umask 077

runner=$(cd -- "$(dirname -- "$0")" && pwd -P)
project=$(cd -- "$runner/../../.." && pwd -P)
base=$project/build/zotero-figure/run
assets=$base/assets
allowlist=$project/build/zotero-figure/score/subset.local.json
stock=$assets/zotero-figure-v1.0.9.xpi
stock_sha=14a1f9b2bc6ac9aae6038b3707b3c51fdea08e757ce91f2160fd26cce68f58f9
model_sha=6c25a56caf796a074e26def15eea9018686836155fd9e15e5e0950e9c08a4cac
trace_sha=3d6928199a27c04eb9c9c019fa5c26ee32f6848375e1ae14e5e9cb7feeedf99a
zotero_sha=eac751d855b68cfbcf9628699d1bbd19765004ed845d56a77faa035f17a97f6c
allowlist_sha=b7f1e4a5e75446b1ce7748a7edd28db43eed5adfb1d6697920702ca35748e471
model_rel=chrome/content/models/darknoah99/DocLayout-YOLO-DocStructBench-onnx/doclayout-yolo-docstructbench-q8-6c25a56c.onnx
model_name=${model_rel##*/}
addon_id=zoterofigure@polygon.org
runtime_archive=$assets/Zotero-9.0.3_linux-x86_64.tar.xz
runtime_ht=$assets/runtime.sha256
xvfb=$assets/xvfb-root

usage() {
  printf '%s\n' 'Usage:' '  run.sh smoke RUN_ID [INSTRUMENTED_XPI]' '  run.sh qa RUN_ID [INSTRUMENTED_XPI]' '  run.sh seal RUN_ID INSTRUMENTED_XPI' '  run.sh formal RUN_ID INSTRUMENTED_XPI APPROVED_SEAL_SHA256' >&2
  exit 2
}
check_hash() { printf '%s  %s\n' "$1" "$2" | sha256sum -c --status; }
file_hash() { sha256sum -- "$1" | cut -d ' ' -f 1; }
mode=${1:-}
run_id=${2:-}
[[ $run_id =~ ^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$ ]] || usage
plugin=${3:-$stock}
case $mode in
  smoke|qa) (( $# == 2 || $# == 3 )) || usage ;;
  seal) (( $# == 3 )) || usage ;;
  formal) (( $# == 4 )) && [[ ${4:-} =~ ^[0-9a-f]{64}$ ]] || usage ;;
  *) usage ;;
esac
[[ $mode == smoke || $mode == qa || $plugin != "$stock" ]] || usage
trace=false
if [[ $plugin != "$stock" ]]; then trace=true; fi

audit_assets() {
  check_hash "$stock_sha" "$stock"
  if [[ $trace == true ]]; then check_hash "$trace_sha" "$plugin"; fi
  check_hash "$zotero_sha" "$runtime_archive"
  check_hash "$allowlist_sha" "$allowlist"
  [[ $(bsdtar -xOf "$plugin" manifest.json | jq -r '.version + ":" + .applications.zotero.id') == "1.0.9:$addon_id" ]]
  [[ $(bsdtar -xOf "$plugin" "$model_rel" | sha256sum | cut -d ' ' -f 1) == "$model_sha" ]]
  (cd -- "$assets" && sha256sum -c --quiet runtime.sha256)
  (cd -- "$assets/arch-pkgs" && sha256sum -c --quiet arch-verified.sha256)
}
seal_json() {
  jq -Sn \
    --arg runID "$run_id" --arg hostRuntime "$(uname -srvmo)" \
    --arg zotero "$zotero_sha" --arg runtimeFiles "$(file_hash "$runtime_ht")" \
    --arg xPackages "$(file_hash "$assets/arch-pkgs/arch-verified.sha256")" \
    --arg stockXpi "$stock_sha" --arg executionXpi "$(file_hash "$plugin")" --arg model "$model_sha" \
    --arg input "$allowlist_sha" --arg runner "$(cd -- "$runner" && sha256sum bootstrap.js inside.sh manifest.json offline-filter.c run.sh user.js | sha256sum | cut -d ' ' -f 1)" \
    --arg sandbox "$(file_hash "$(command -v bwrap)")" --argjson trace "$trace" \
    '{schema:1,runID:$runID,zoteroVersion:"9.0.3",pluginVersion:"1.0.9",hostRuntime:$hostRuntime,trace:$trace,
      sha256:{zotero:$zotero,runtimeFiles:$runtimeFiles,xPackages:$xPackages,stockXpi:$stockXpi,executionXpi:$executionXpi,model:$model,input:$input,runner:$runner,sandbox:$sandbox}}'
}

audit_assets
if [[ $mode == seal ]]; then
  mkdir -p "$base/seals"
  (set -o noclobber; seal_json > "$base/seals/$run_id.json")
  sha256sum "$base/seals/$run_id.json"
  exit
fi
if [[ $mode == formal ]]; then
  check_hash "$4" "$base/seals/$run_id.json"
  [[ $(seal_json | sha256sum | cut -d ' ' -f 1) == "$4" ]]
fi

out=$base/$run_id
mkdir -- "$out"
on_exit() {
  local rc=$?
  set +e
  printf '%s\n' "$rc" > "$out/exit.status"
  (cd -- "$out"; find . -maxdepth 1 -type f ! -name records.sha256 -print0; if [[ -d outputs ]]; then find outputs -type f -print0; fi) |
    sort -z | (cd -- "$out" && xargs -0 -r sha256sum) > "$out/records.sha256"
}
trap on_exit EXIT
seal_json > "$out/seal.json"
if [[ $mode == formal ]]; then check_hash "$4" "$out/seal.json"; fi
exec 9> "$base/timing.lock"
flock -xn 9
mkdir -p "$out/input" "$out/profile/extensions" "$out/data" "$out/driver"
readlink /proc/self/ns/net > "$out/host.net.namespace"

case $mode in
  smoke) docs='.warmup | [.]'; phase_seconds=80; expected_count=1 ;;
  # QA chose the shortest full approved PDF before examining outputs (break ties by input order).
  qa) docs='.documents | to_entries | min_by([.value.page_count,.key]) | [.value]'; phase_seconds=120; expected_count=1 ;;
  formal) docs='.documents'; phase_seconds=5400; expected_count=17 ;;
esac
jq -e "$docs | length == $expected_count" "$allowlist" > /dev/null
jq -ce "$docs | to_entries | map(.value + {index:.key}) | .[]" "$allowlist" > "$out/stage.local.jsonl"
: > "$out/staged.jsonl"
while IFS= read -r row; do
  id=$(jq -er '.id | match("^[a-zA-Z0-9-]+$").string' <<< "$row")
  sha=$(jq -er '.sha256 | match("^[0-9a-f]{64}$").string' <<< "$row")
  pages=$(jq -er '.page_count | select(. > 0 and . == floor)' <<< "$row")
  path=$(jq -er .path <<< "$row")
  idx=$(jq -er .index <<< "$row")
  printf -v name '%04d-%s.pdf' "$idx" "$id"
  cp --reflink=auto -- "$path" "$out/input/$name"
  check_hash "$sha" "$out/input/$name"
  [[ $(LC_ALL=C pdfinfo "$out/input/$name" | awk '/^Pages:/ {print $2}') == "$pages" ]]
  jq -c --arg staged "$name" '{id,sha256,page_count,staged:$staged}' <<< "$row" >> "$out/staged.jsonl"
done < "$out/stage.local.jsonl"
jq -s --arg mode "$mode" --argjson secs "$phase_seconds" --argjson trace "$trace" '{mode:$mode,trace:$trace,phaseDeadlineSeconds:$secs,documents:.}' "$out/staged.jsonl" > "$out/plan.json"
cp -- "$plugin" "$out/profile/extensions/$addon_id.xpi"
check_hash "$(jq -er .sha256.executionXpi "$out/seal.json")" "$out/profile/extensions/$addon_id.xpi"
cp -- "$runner/user.js" "$out/profile/user.js"
cp -- "$runner/manifest.json" "$runner/bootstrap.js" "$out/driver/"
(cd -- "$out/driver" && zip -q -X "$out/profile/extensions/offline-figure-bench@local.invalid.xpi" manifest.json bootstrap.js)
cc -O2 -Wall -Wextra -Werror "$runner/offline-filter.c" -o "$out/driver/offline-filter"
"$out/driver/offline-filter" > "$out/offline-filter.bpf"
exec 8< "$out/offline-filter.bpf"

# Bubblewrap gets no host home, desktop sockets, WSL mount, host /run, or NIC.
# Only the named run directory is writable and only staged PDFs are mounted.
timeout -k 5s "$((2 * phase_seconds + 35))s" bwrap \
  --unshare-net --unshare-pid --unshare-ipc --unshare-uts --die-with-parent --new-session --seccomp 8 \
  --clearenv --setenv PATH /usr/bin --setenv LANG C.UTF-8 --setenv LC_ALL C.UTF-8 --setenv TZ UTC \
  --ro-bind /usr /usr --overlay-src /usr/bin --overlay-src "$xvfb/usr/bin" --ro-overlay /usr/bin \
  --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib /lib64 --symlink usr/bin /sbin \
  --ro-bind-try /etc/fonts /etc/fonts --ro-bind-try /etc/ld.so.cache /etc/ld.so.cache \
  --ro-bind-try /etc/glvnd /etc/glvnd --ro-bind-try /sys/devices/system/cpu /sys/devices/system/cpu \
  --proc /proc --dev /dev --tmpfs /tmp \
  --bind "$out" /run --ro-bind "$out/input" /run/input --ro-bind "$out/plan.json" /run/plan.json \
  --ro-bind "$runner/inside.sh" /inside.sh --ro-bind "$assets/zotero" /zotero --ro-bind "$xvfb" /xvfb \
  --chdir /run /usr/bin/bash /inside.sh > "$out/sandbox.log" 2>&1
[[ $(<"$out/host.net.namespace") != $(<"$out/net.namespace") ]]
[[ -f $out/complete.json && ! -e $out/failure.json ]]
find "$out/data/zotero-figure" -type f -name "$model_name" -print0 | xargs -0 -r sha256sum > "$out/loaded-models.local.sha256"
[[ $(grep -c "$model_sha" "$out/loaded-models.local.sha256") == 1 ]]
