#!/bin/sh
# Real catalogues, isolated fake entries. Never touch the live ROM folders or presence API.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
remote=$(adb shell mktemp -d /data/local/tmp/qj-test.XXXXXX | tr -d '\r')
case "$remote" in /data/local/tmp/qj-test.??????) ;; *) exit 1 ;; esac
trap 'rm -rf "$tmp"; adb shell rm -rf "$remote"' EXIT
sh build-library.sh "$tmp/library.dex"
adb push "$tmp/library.dex" "$remote/"
adb shell -T "cd $remote && sh -e" <<'TEST'
chmod 444 library.dex
export CLASSPATH="$PWD/library.dex"
scan() { app_process / OdinLibrary "$PWD"; }
art=ES-DE/quijoue
mkdir -p ES-DE Emulations/ROMs/switch Emulations/ROMs/n64 Emulations/ROMs/windows
echo test > "Emulations/ROMs/switch/.Mario Kart 8 Deluxe.xci.part"
echo test > "Emulations/ROMs/switch/Game [0100000000000800][Update].nsp"
echo test > "Emulations/ROMs/n64/Super Mario 64 (USA).z64"
echo test > "Emulations/ROMs/windows/Portal 2.art"
scan
test "$(wc -l < "$art/library.tsv")" -eq 2
test ! -s "$art/pending.tsv"
mv "Emulations/ROMs/switch/.Mario Kart 8 Deluxe.xci.part" "Emulations/ROMs/switch/Mario Kart 8 Deluxe.xci"
scan
test "$(wc -l < "$art/library.tsv")" -eq 3
test ! -s "$art/pending.tsv"
test "$(find "$art" -name '*.jpg' | wc -l)" -eq 6
for kind in covers fanart; do test -s "$art/switch/$kind/Mario Kart 8 Deluxe.jpg"; done
before=$(stat -c %Y "$art/switch/covers/Mario Kart 8 Deluxe.jpg")
rm "$art/switch/fanart/Mario Kart 8 Deluxe.jpg"
scan
test -s "$art/switch/fanart/Mario Kart 8 Deluxe.jpg"
test "$before" = "$(stat -c %Y "$art/switch/covers/Mario Kart 8 Deluxe.jpg")"
mkdir -p Emulations/ROMs/mugen ES-DE/downloaded_media/mugen/{covers,fanart}
echo test > "Emulations/ROMs/mugen/Local Game.desktop"
scan
test "$(wc -l < "$art/pending.tsv")" -eq 1
for kind in covers fanart; do
    cp "$art/windows/$kind/Portal 2.jpg" "ES-DE/downloaded_media/mugen/$kind/Local Game.jpg"
done
scan
test ! -s "$art/pending.tsv"
test ! -e "$art/mugen/covers/Local Game.jpg"
rm "Emulations/ROMs/mugen/Local Game.desktop"
rm "Emulations/ROMs/switch/Mario Kart 8 Deluxe.xci"
scan
test "$(wc -l < "$art/library.tsv")" -eq 2
test -s "$art/switch/covers/Mario Kart 8 Deluxe.jpg"
TEST
