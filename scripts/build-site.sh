#!/bin/sh
# Assemble the project website (GitHub Pages) into site/dist from site/ plus
# the shared font, icon and screenshots, so no binary is stored twice.
set -eu
cd "$(dirname "$0")/.."
rm -rf site/dist
mkdir -p site/dist/fonts site/dist/media
cp site/index.html site/dist/
cp apps/web/public/favicon.svg site/dist/
cp apps/web/public/fonts/recursive.woff2 apps/web/public/fonts/Recursive-OFL.txt site/dist/fonts/
cp docs/media/*.png site/dist/media/
echo "Site ready in site/dist"
