#!/usr/bin/env bash
set -euo pipefail

if (( $# < 1 || $# > 2 )) || [[ ! $1 =~ ^[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
  printf 'Usage: bash scripts/download-hf.sh OWNER/DATASET [DESTINATION]\n' >&2
  exit 2
fi
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
destination=${2:-$repo/build/hf-public}
if [[ -e $destination || -L $destination ]]; then
  printf 'Destination already exists: %s\n' "$destination" >&2
  exit 2
fi
mkdir -p -- "$(dirname -- "$destination")"
staging=$(mktemp -d -- "${destination}.download.XXXXXXXX")
trap 'rm -r -- "$staging"' EXIT

revision=()
if [[ -n ${HF_REVISION:-} ]]; then
  revision=(--revision "$HF_REVISION")
fi
hf download "$1" --type dataset "${revision[@]}" --local-dir "$staging"
(
  cd -- "$staging"
  # Reject unsafe names before handing a remote checksum list to sha256sum.
  LC_ALL=C awk '
    NF != 2 || length($1) != 64 || $1 ~ /[^a-f0-9]/ ||
      $2 !~ /^[[:alnum:]_.\/-]+$/ || $2 ~ /^\// ||
      $2 ~ /(^|\/)\.\.?($|\/)/ { exit 1 }
    END { if (!NR) exit 1 }
  ' SHA256SUMS.txt
  sha256sum --strict --quiet -c SHA256SUMS.txt
)
# -T prevents moving the temporary tree into an existing directory.
mv --no-clobber -T -- "$staging" "$destination"
if [[ -e $staging ]]; then
  printf 'Destination appeared during download: %s\n' "$destination" >&2
  exit 2
fi
trap - EXIT
printf 'Verified dataset at %s\n' "$destination"
