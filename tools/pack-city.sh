#!/bin/sh
# Package the baked city for a release or for copying to a server:  tools/pack-city.sh
set -e
cd "$(dirname "$0")/.."
V=$(sed -n 's/.*"v":"\([0-9a-f]*\)".*/\1/p' web/public/city/meta.json); [ -n "$V" ] || { echo "no baked city; run npm run bake"; exit 1; }
mkdir -p release; F=living-boston-city-$V.tar
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf "release/$F" -C web/public city
S=$(sha256sum "release/$F" | cut -d' ' -f1)
printf 'CITY_FILE=%s\nCITY_SHA256=%s\n' "$F" "$S" > deploy/city.env
ls -lh "release/$F"; echo "pinned in deploy/city.env"
