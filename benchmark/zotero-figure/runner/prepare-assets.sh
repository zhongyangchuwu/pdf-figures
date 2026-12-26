#!/usr/bin/bash
set -euo pipefail
umask 077
runner=$(cd -- "$(dirname -- "$0")" && pwd -P)
project=$(cd -- "$runner/../../.." && pwd -P)
base=$project/build/zotero-figure/run
assets=$base/assets
zotero=Zotero-9.0.3_linux-x86_64.tar.xz
extension=zotero-figure-v1.0.9.xpi
model=chrome/content/models/darknoah99/DocLayout-YOLO-DocStructBench-onnx/doclayout-yolo-docstructbench-q8-6c25a56c.onnx

[[ $(uname -m) == x86_64 ]] && test -r /usr/share/pacman/keyrings/archlinux.gpg
mkdir -p "$base"
mkdir -- "$assets"
cd -- "$assets"
mkdir -p zotero xvfb-root arch-pkgs/gnupg
export GNUPGHOME=$assets/arch-pkgs/gnupg
chmod 700 "$GNUPGHOME"

get() {
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 1 --connect-timeout 5 --max-time 75 -o "$2.part" "$1" || return
  mv -- "$2.part" "$2"
}
verify() { printf '%s  %s\n' "$1" "$2" | sha256sum -c; }

zotero_url=https://download.zotero.org/client/release/9.0.3/$zotero
printf '%s\n' "$zotero_url" > zotero.url
get "$zotero_url" "$zotero"
verify eac751d855b68cfbcf9628699d1bbd19765004ed845d56a77faa035f17a97f6c "$zotero"
sha256sum "$zotero" > zotero-archive.sha256
bsdtar -xf "$zotero" -C zotero --strip-components 1
[[ $(sed -n 's/^Version=//p' zotero/app/application.ini) == 9.0.3 ]]

get https://github.com/MuiseDestiny/zotero-figure/releases/download/v1.0.9/zotero-figure.xpi "$extension"
verify 14a1f9b2bc6ac9aae6038b3707b3c51fdea08e757ce91f2160fd26cce68f58f9 "$extension"
[[ $(bsdtar -xOf "$extension" manifest.json | jq -r .version) == 1.0.9 ]]
bsdtar -xOf "$extension" "$model" > model.onnx
verify 6c25a56caf796a074e26def15eea9018686836155fd9e15e5e0950e9c08a4cac model.onnx

(
  cd arch-pkgs
  gpg --batch --dearmor -o "$PWD/archlinux.gpg" /usr/share/pacman/keyrings/archlinux.gpg
  while read -r hash name f; do
    for suffix in '' .sig; do
      get "https://geo.mirror.pkgbuild.com/extra/os/x86_64/$f$suffix" "$f$suffix" ||
        get "https://archive.archlinux.org/packages/${name:0:1}/$name/$f$suffix" "$f$suffix"
    done
    verify "$hash" "$f"
    gpgv --keyring "$PWD/archlinux.gpg" "$f.sig" "$f" 2>> signature.log
    sha256sum "$f" "$f.sig" >> arch-verified.sha256
    bsdtar -xf "$f" -C ../xvfb-root --exclude .PKGINFO --exclude .BUILDINFO --exclude .MTREE --exclude .INSTALL
  done <<'PACKAGES'
656df66ba73b7c9d84faf25465d64a4a81f5b67a7e16b8d8fe04599a311e6f8a xorg-fonts-encodings xorg-fonts-encodings-1.1.0-2-any.pkg.tar.zst
d9f91015306eec5167f1573173a5df1ce6621bb59e36d9f97d5a753b797a0463 libfontenc libfontenc-1.1.10-1-x86_64.pkg.tar.zst
77456011512b0567978c55e96bbab998f65af145b70f4580d61043f46b3efa78 libxfont2 libxfont2-2.0.10-1-x86_64.pkg.tar.zst
78f14e9854c70527975cf2204a6dcbb55473ccda8f4da953b8f15618f167a0f3 libxkbfile libxkbfile-1.2.0-1-x86_64.pkg.tar.zst
662f4ad50763b9d4192bb4f2bbd81ba3c50630a0ec2a83a13deb8770f785734d xorg-xkbcomp xorg-xkbcomp-1.5.0-1-x86_64.pkg.tar.zst
dc1dce9a0aa737d39344d15232a62ab6b1963bb5763360bf166c11699c37e3f5 xorg-setxkbmap xorg-setxkbmap-1.3.5-1-x86_64.pkg.tar.zst
ffc96603256e395d859dbcda46a250c82b6ce77f59a3c43d08ad01e1178ef282 xorg-server-common xorg-server-common-26.1.0-4-x86_64.pkg.tar.zst
df9e0d1f29ae0135a49b17157841a4cc7c97869f9f27fd7480fff64f9afb94b7 xorg-xauth xorg-xauth-1.1.5-1-x86_64.pkg.tar.zst
4778658518f756da6f4e99e46e7e403c0fc6c1a3a694c729294a5990157c2824 xorg-server-xvfb xorg-server-xvfb-26.1.0-4-x86_64.pkg.tar.zst
b916eef928cf877941d6b0fc20df3bafcb6b964287fc45c273507a1ebd4cf62a xorg-xdpyinfo xorg-xdpyinfo-1.4.0-1-x86_64.pkg.tar.zst
PACKAGES
)
find zotero xvfb-root -type f -print0 | sort -z | xargs -0 -r sha256sum > runtime.sha256
