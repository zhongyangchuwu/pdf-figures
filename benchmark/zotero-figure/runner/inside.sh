#!/usr/bin/bash
set -euo pipefail
umask 077
readlink /proc/self/ns/net > /run/net.namespace
ip -brief link > /run/net.links
ip route show table all > /run/net.routes
ip -6 route show table all >> /run/net.routes
[[ $(wc -l </run/net.links) == 1 && $(cut -d ' ' -f 1 /run/net.links) == lo ]]
! grep -qvE '(^$| dev lo( |$))' /run/net.routes
for address in 127.0.0.1 ::1; do
  if ( : >"/dev/tcp/$address/9" ) 2>"/run/net-probe-$address.log"; then exit 1; fi
  grep -q 'Operation not permitted' "/run/net-probe-$address.log"
done

export HOME=/run/home XDG_CONFIG_HOME=/run/home/config XDG_DATA_HOME=/run/home/share XDG_CACHE_HOME=/run/home/cache
export XDG_RUNTIME_DIR=/run/home/runtime TMPDIR=/tmp GDK_BACKEND=x11 MOZ_ENABLE_WAYLAND=0 LIBGL_ALWAYS_SOFTWARE=1
mkdir -m 700 -p "$HOME" "$XDG_RUNTIME_DIR"
export __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/50_mesa.json
mkdir -m 1777 /tmp/.X11-unix
LD_LIBRARY_PATH=/xvfb/usr/lib /xvfb/usr/bin/Xvfb \
  -displayfd 1 -screen 0 1280x900x24 -nolisten tcp -extension GLX >/run/display.number 2>/run/xvfb.log &
xvfb=$!
cleanup() {
  if [[ -n ${sampler:-} ]]; then kill "$sampler" 2>/dev/null || :; fi
  if [[ -n ${app:-} ]]; then kill "$app" 2>/dev/null || :; fi
  kill "$xvfb" 2>/dev/null || :
}
trap cleanup EXIT
for ((i=0; i<100; ++i)); do
  if [[ -s /run/display.number ]]; then break; fi
  kill -0 "$xvfb"
  sleep .1
done
read -r number </run/display.number
[[ $number =~ ^[0-9]+$ ]]
export DISPLAY=:$number
/xvfb/usr/bin/xdpyinfo > /run/display.info

# Samples are all visible sandbox processes, including Xvfb and minor measurement overhead.
# Aggregate RSS double counts shared pages and is not a unique-memory measurement.
(
  while :; do
    read -r uptime _ </proc/uptime
    printf '\n@ %s\n' "$uptime"
    ps -eo pid,ppid,rss,time,comm
    sleep 1
  done
) > /run/resources.log &
sampler=$!
/zotero/zotero -no-remote -profile /run/profile -ZoteroDebugText >/run/zotero.log 2>&1 &
app=$!
wait "$app"
app=
