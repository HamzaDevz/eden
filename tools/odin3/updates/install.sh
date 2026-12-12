#!/bin/sh
# Installs the progress window app, then update.sh and boot.sh, which starts it at every boot, as root on
# the console (RootCmd). Only a changed boot.sh restarts xboxd: the pads reconnect within seconds.
set -e
cd "$(dirname "$0")"
L=/data/local/tmp/odin3
apk=$(sh app/build.sh "$(mktemp -d)/odin3-update.apk")
adb install -r "$apk"
rm -r "${apk%/*}"
adb push update.sh ../xboxd/boot.sh $L/
adb shell "CLASSPATH=$L/rootcmd.dex app_process / RootCmd sh $L/boot.sh install"
adb shell tail -n 1 $L/boot.log
