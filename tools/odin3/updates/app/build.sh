#!/bin/sh
# build.sh [apk] : builds fr.odin3.update, the progress window update.sh shows at boot, signed with the
# Mac's debug key like our forks. versionCode = 1 + the commits touching this folder.
set -e
cd "$(dirname "$0")"
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
BT=$SDK/build-tools/36.1.0
JAR=$SDK/platforms/android-35/android.jar
APK=${1:-${TMPDIR:-/tmp}/odin3-update.apk}
PATH=$(/usr/libexec/java_home -v 17+)/bin:$PATH
OUT=$(mktemp -d)
vc=$(git rev-list --count HEAD -- .)
"$BT/aapt2" link -I "$JAR" --manifest AndroidManifest.xml --version-code $((vc + 1)) \
    --version-name "1.$((vc + 1))-$(git rev-parse --short=10 HEAD)" -o "$OUT/base.apk"
javac -encoding UTF-8 --release 11 -cp "$JAR" -d "$OUT/classes" fr/odin3/update/*.java
"$BT/d8" --min-api 33 --lib "$JAR" --output "$OUT" "$OUT"/classes/fr/odin3/update/*.class
(cd "$OUT" && zip -q base.apk classes.dex)
"$BT/zipalign" -f 4 "$OUT/base.apk" "$OUT/aligned.apk"
"$BT/apksigner" sign --ks "$HOME/.android/debug.keystore" --ks-pass pass:android --ks-key-alias androiddebugkey \
    --out "$APK" "$OUT/aligned.apk"
rm -rf "$OUT" "$APK.idsig"
echo "$APK"
