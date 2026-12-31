#!/bin/sh
# Build the outbound Qui joue relay without starting a temporary public tunnel.
set -eu
cd "$(dirname "$0")"
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
NDK=${ANDROID_NDK:-$SDK/ndk/28.2.13676358}/toolchains/llvm/prebuilt/darwin-x86_64/bin
export GOOS=android GOARCH=arm64 CGO_ENABLED=1 CC="$NDK/aarch64-linux-android33-clang"
"${GO:-go}" build -trimpath -ldflags '-s -w -checklinkname=0' -o "$1" .
