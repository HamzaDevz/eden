#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
ESDE=$tmp
ANDROID_DATA_ROOT=$tmp
mkdir -p "$tmp/logs" "$tmp/eden/files/log"
sed -n '/^started_with() {/,/^}/p' presence.sh > "$tmp/detect.sh"
. "$tmp/detect.sh"
activity=eden/org.yuzu.yuzu_emu.activities.EmulationActivity
log=$tmp/eden/files/log/eden_log.txt
cat > "$tmp/logs/es_log.txt" <<'LOG'
Info:   Launching game "Zelda : Skyward Sword HD" from system "Nintendo Switch (switch)"...
Info:   Package: eden
LOG
check() {
    expected=$(printf '{"game":"%s","system":"Nintendo Switch"%s}\nswitch\n%s' "$1" "${2-}" "$1")
    actual=$(started_with "$activity")
    [ "$actual" = "$expected" ] || { echo "Expected $expected, got $actual" >&2; exit 1; }
}
check 'Zelda : Skyward Sword HD'
echo '[ 1.6] Core <Info> core/core.cpp:230:Load: Loading Zelda: Skyward Sword HD (01002DA013484000) ...' > "$log"
check 'Zelda : Skyward Sword HD' ',"titleId":"01002DA013484000"'
echo '[ 17.5] Core <Info> core/core.cpp:230:Load: Loading Donkey Kong Country Returns HD (01009D901BC56000) ...' >> "$log"
check 'Donkey Kong Country Returns HD' ',"titleId":"01009D901BC56000"'
: > "$tmp/logs/es_log.txt"
check 'Donkey Kong Country Returns HD' ',"titleId":"01009D901BC56000"'
[ -z "$(started_with dolphin/.EmulationActivity)" ]
