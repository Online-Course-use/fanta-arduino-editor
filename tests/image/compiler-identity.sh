#!/bin/sh
# Run in Linux as root or the image's unprivileged UID, from any directory.
set -eu
launcher="$(dirname "$0")/../../compiler/image/arduino-sandbox"
identity=$(/bin/sh "$launcher" --identity)
printf '%s\n' "$identity" | awk '
  $1 == "Uid:" && $2 == 1000 && $3 == 1000 && $4 == 1000 && $5 == 1000 { uid = 1 }
  $1 == "Gid:" && $2 == 1000 && $3 == 1000 && $4 == 1000 && $5 == 1000 { gid = 1 }
  $1 == "Groups:" && (NF == 1 || (NF == 2 && $2 == 1000)) { groups = 1 }
  $1 == "CapEff:" && $2 ~ /^0+$/ { caps = 1 }
  $1 == "NoNewPrivs:" && $2 == 1 { nnp = 1 }
  END { exit !(uid && gid && groups && caps && nnp) }
'
printf '%s\n' 'PASS: UID/GID 1000, restricted groups, zero effective capabilities, no-new-privs'
