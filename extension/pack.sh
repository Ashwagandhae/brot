#!/bin/sh
# builds and zips the extension into an installable xpi
set -e
cd "$(dirname "$0")"
npm run build
version=$(node -p "require('./dist/manifest.json').version")
out="broetchen-$version.xpi"
rm -f "$out"
cd dist && zip -qr "../$out" . && cd ..
echo "wrote extension/$out"
