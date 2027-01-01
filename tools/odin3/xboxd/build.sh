#!/bin/sh
# Builds the Xbox Wireless Adapter daemon, the dex of PadOff, RootCmd and PanelReset, pushes them with boot.sh and
# installs them as root through AYN's pservice: boot.sh then starts xboxd at every boot.
set -e
cd "$(dirname "$0")"
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
NDK=${ANDROID_NDK:-$SDK/ndk/28.2.13676358}/toolchains/llvm/prebuilt/darwin-x86_64/bin
L=/data/local/tmp/odin3
OUT=$(mktemp -d)
"$NDK/clang++" --target=aarch64-linux-android33 -std=c++20 -O2 -Wall -Wno-unused-result \
    -static-libstdc++ -pthread -s \
    xboxd.cpp dongle.cpp mt76.cpp gip.cpp usb.cpp controller.cpp pads.cpp copies.cpp notify.cpp -o "$OUT/xboxd"
# d8 runs on the java in PATH
PATH=$(/usr/libexec/java_home -v 17+)/bin:$PATH
for dex in padoff:"PadOff PadNotify" rootcmd:RootCmd panelreset:PanelReset; do
    mkdir "$OUT/${dex%%:*}"
    classes=$(for c in ${dex#*:}; do echo "$c.java"; done)
    javac --release 11 -cp "$SDK/platforms/android-35/android.jar" -d "$OUT/${dex%%:*}" $classes
    "$SDK/build-tools/36.1.0/d8" --min-api 33 --output "$OUT/${dex%%:*}" "$OUT/${dex%%:*}"/*.class
    mv "$OUT/${dex%%:*}/classes.dex" "$OUT/${dex%%:*}.dex"
done
adb shell mkdir -p $L
adb push "$OUT/xboxd" boot.sh "$OUT/padoff.dex" "$OUT/rootcmd.dex" "$OUT/panelreset.dex" $L/
adb shell "CLASSPATH=$L/rootcmd.dex app_process / RootCmd sh $L/boot.sh install"
adb shell tail -n 1 $L/boot.log
rm -r "$OUT"
