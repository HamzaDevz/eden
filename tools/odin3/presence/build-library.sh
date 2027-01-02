#!/bin/sh
set -eu
cd "$(dirname "$0")"
sdk=${ANDROID_HOME:-$HOME/Library/Android/sdk}
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
PATH=$(/usr/libexec/java_home -v 17+)/bin:$PATH
jar=$sdk/platforms/android-35/android.jar
javac --release 11 -cp "$jar" -d "$out" OdinLibrary.java
"$sdk/build-tools/36.1.0/d8" --min-api 33 --lib "$jar" --output "$out" "$out"/*.class
mv "$out/classes.dex" "$1"
