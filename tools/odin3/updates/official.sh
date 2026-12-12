#!/bin/zsh
# official.sh : hands the latest official PPSSPP to the console through publish.sh, which refuses any APK
# not signed by the key of the installed app. Its settings live in its data and survive the update; RetroArch
# stays on its pinned nightly. An already published build is skipped.
set -e
D=${0:A:h}
tmp=$(mktemp -d)
trap 'rm -rf $tmp' EXIT
url=$(curl -fsSL https://www.ppsspp.org/download/ | grep -oE 'https://www\.ppsspp\.org/files/[0-9_]+/ppsspp\.apk' | head -n 1)
curl -fsSL --retry 3 -o $tmp/ppsspp.apk $url
for apk in $tmp/*.apk; do
  $D/publish.sh $apk 2>&1 | grep -v 'already the published build' || true
done
