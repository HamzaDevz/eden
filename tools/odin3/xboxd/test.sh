#!/bin/sh
# Builds copies_test, runs it on the console, then shows what it would swap there, changing nothing
set -e
cd "$(dirname "$0")"
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
NDK=${ANDROID_NDK:-$SDK/ndk/28.2.13676358}/toolchains/llvm/prebuilt/darwin-x86_64/bin
L=/data/local/tmp/odin3
OUT=$(mktemp -d)
"$NDK/clang++" --target=aarch64-linux-android33 -std=c++20 -O2 -Wall -Wno-unused-result \
    -static-libstdc++ copies_test.cpp copies.cpp -o "$OUT/copies_test"
adb push "$OUT/copies_test" $L/ >/dev/null
rm -r "$OUT"
adb shell $L/copies_test
# RootCmd only shows the first line
adb shell "echo '$L/copies_test --console > $L/copies.txt; chmod 644 $L/copies.txt' > $L/copies.sh; CLASSPATH=$L/rootcmd.dex app_process / RootCmd sh $L/copies.sh; cat $L/copies.txt"
