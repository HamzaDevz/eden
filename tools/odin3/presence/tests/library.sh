#!/bin/sh
# ANDROID_SERIAL=<Odin> sh tests/library.sh. Never starts the presence loop or sends any reports.
set -eu
cd "$(dirname "$0")/.."
{
    sed -n '/^indexed_rom() {/,/^}/p; /^rom() {/,/^}/p; /^picture() {/,/^}/p' presence.sh
    cat <<'CHECK'
ESDE=/storage/FBDD-1F17/ES-DE
valid() {
    [ -n "$1" ] || return 1
    signature=$(od -An -tx1 -N12 "$1" | tr -d ' ')
    case "$signature" in ffd8ff*|89504e470d0a1a0a*|52494646????????57454250*) return 0 ;; esac
    return 1
}
total=0
missing=0
while IFS="$(printf '\t')" read -r system game stem expected; do
    file=$(rom "$system" "$game")
    total=$((total + 1))
    if [ -z "$file" ] || ! valid "$(picture "$system" "$file" covers 3dboxes)" ||
       ! valid "$(picture "$system" "$file" fanart screenshots titlescreens miximages)"; then
        echo "Missing artwork: $system $game"
        missing=$((missing + 1))
    fi
done < "$ESDE/quijoue/library.tsv"
echo "$total entries, $missing missing"
[ "$total" -gt 0 ] && [ "$missing" -eq 0 ]
CHECK
} | adb shell -T sh
