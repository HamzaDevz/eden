#!/bin/sh
# Builds the guest relay and cloudflared, fetches scrcpy's server, pushes them to the console.
# Needs Go 1.27 (GO=/path/to/go). "guest.sh start" on the console then gives the link.
set -e
cd "$(dirname "$0")"
GO=${GO:-go}
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
NDK=${ANDROID_NDK:-$SDK/ndk/28.2.13676358}/toolchains/llvm/prebuilt/darwin-x86_64/bin
CACHE=$HOME/Library/Caches/odin3-guest
L=/data/local/tmp/odin3/guest
CLOUDFLARED=2026.12.2
SCRCPY=5.2 # as scrcpyVersion in capture.go: the server refuses any other
SCRCPY_SHA256=24c077cb675b72adfa759e9d46a561585201a999fba172e196de85c71aae7e56
mkdir -p "$CACHE"
# cgo gives Go the console's own DNS: its resolver looks for a resolv.conf Android does not have
export GOOS=android GOARCH=arm64 CGO_ENABLED=1 CC="$NDK/aarch64-linux-android33-clang"
FLAGS="-s -w -checklinkname=0"
"$GO" build -trimpath -ldflags "$FLAGS" -o "$CACHE/guest" .
if [ ! -f "$CACHE/cloudflared-$CLOUDFLARED" ]; then
    src=$(mktemp -d)
    git clone -q --depth 1 --branch $CLOUDFLARED https://github.com/cloudflare/cloudflared "$src"
    (cd "$src" && "$GO" build -mod=mod -trimpath \
        -ldflags "$FLAGS -X main.Version=$CLOUDFLARED" -o "$CACHE/cloudflared-$CLOUDFLARED" ./cmd/cloudflared)
    rm -rf "$src"
fi
jar=$CACHE/scrcpy-server-v$SCRCPY
[ -f "$jar" ] || curl -fsSL -o "$jar" \
    https://github.com/Genymobile/scrcpy/releases/download/v$SCRCPY/scrcpy-server-v$SCRCPY
echo "$SCRCPY_SHA256  $jar" | shasum -a 256 -c -
adb shell mkdir -p $L
adb push "$CACHE/guest" guest.sh $L/
adb push "$CACHE/cloudflared-$CLOUDFLARED" $L/cloudflared
adb push "$jar" $L/scrcpy-server.jar
adb shell chmod 755 $L/guest $L/guest.sh $L/cloudflared
