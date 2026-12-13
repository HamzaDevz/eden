#!/bin/zsh
# publish.sh [--check] [--force] <apk> [<fork checkout>] : hands a validated build to the Odin 3, which installs it by itself at its
# next boot (update.sh). The APK goes to a release of HamzaDevz/<fork> at the commit it was built from, and its line
# replaces the app's one in manifest.txt, an asset of HamzaDevz/eden's odin3-updates release.
# Nothing goes out unless every check passes:
#   - the app is in apps.txt and the APK is signed by the key recorded there (pm would refuse any other);
#   - not test-only (pm refuses it), minSdk <= 35, arm64-v8a libraries when it has native code, the activity ES-DE starts present and exported;
#   - fork: checkout (odin3 or a worktree) with no tracked change, HEAD pushed to origin/odin3, APK built after HEAD's
#     last code change, HEAD descending from the commit published before (none of ours lost), versionCode not lower.
# An official app ("-" in apps.txt: PPSSPP, melonDS) is given without checkout and goes to a release of HamzaDevz/eden.
# Its build-time is 0: the console only installs it over a lower versionCode.
# --force publishes an older build on purpose (going back): the console then installs it even over a newer one.
# --check only runs the checks.
if [[ -z $ODIN3_PUBLISH ]]; then
  export ODIN3_PUBLISH=1
  exec lockf -k ~/.odin3-publish.lock $0 "$@"
fi
set -e
D=${0:A:h}
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
BT=$SDK/build-tools/36.1.0
G=/usr/bin/git
OWNER=HamzaDevz MREPO=eden MTAG=odin3-updates
export PATH=$(/usr/libexec/java_home -v 17+)/bin:$PATH
fail() { print -u2 "refused: $*"; exit 1 }

mode=update check=
[[ $1 = --check ]] && { check=1; shift }
[[ $1 = --force ]] && { mode=force; shift }
[[ -f $1 ]] || { sed -n '2,13s/^# \{0,1\}//p' $0; exit 2 }
apk=${1:A}
src=${2:+${2:A}}

b=$($BT/aapt2 dump badging $apk) || fail "aapt2 cannot read $apk"
pkg=$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<<$b)
vcode=$(sed -n "s/^package: .* versionCode='\([0-9]*\)'.*/\1/p" <<<$b)
vname=$(sed -n "s/^package: .* versionName='\([^']*\)'.*/\1/p" <<<$b)
minsdk=$(sed -n "s/^minSdkVersion:'\([0-9]*\)'.*/\1/p" <<<$b)
native=$(sed -n "s/^native-code: //p" <<<$b)
label=$(sed -n "s/^application-label:'\([^']*\)'.*/\1/p" <<<$b)
app=$(grep "^$pkg " $D/apps.txt) || fail "$pkg is not in apps.txt"
read -r _ fork activity cert <<<$app

signer=$($BT/apksigner verify --print-certs $apk 2>/dev/null | sed -n 's/^Signer #1 certificate SHA-256 digest: //p')
[[ $signer = $cert ]] || fail "signed by ${signer:-nothing valid}, the console's $pkg by $cert"
[[ $b != *"testOnly='-1'"* ]] || fail "test-only build (android:testOnly, an Android Studio run APK): pm refuses it"
(( ${minsdk:-1} <= 35 )) || fail "minSdk $minsdk, the console runs Android 15 (35)"
[[ -z $native || $native = *arm64-v8a* ]] || fail "no arm64-v8a library ($native)"
# The activity's own attributes come before its first child element
exported=$($BT/aapt2 dump xmltree --file AndroidManifest.xml $apk | awk -v want=$activity '
  /E: / { if (own && name == want) { print "found " ex; own = 0; exit } own = /E: (activity|activity-alias) /; name = ""; ex = ""; next }
  own && /android:name\(/ { name = $0; sub(/.*android:name\([^)]*\)="/, "", name); sub(/".*/, "", name) }
  own && /android:exported\(/ { ex = /=(false|0x0+)( |$)/ ? "false" : "true" }
  END { if (own && name == want) print "found " ex }')
[[ $exported = found* && $exported != *false ]] || fail "ES-DE starts $activity: ${exported:-absent} in this APK"

commit=-
if [[ $fork = - ]]; then
  [[ -z $src ]] || fail "$pkg is an official app: no checkout"
  repo=$MREPO target=odin3 tag=apk-$pkg-$vcode btime=0
else
  [[ -n $src ]] || fail "$pkg is built from HamzaDevz/$fork: give its checkout"
  cd $src
  [[ $($G remote get-url origin) = *[:/]$OWNER/$fork(|.git) ]] || fail "$src is not HamzaDevz/$fork"
  $G diff --quiet --ignore-submodules=dirty HEAD -- || fail "$src has uncommitted changes"
  $G fetch -q origin odin3
  $G merge-base --is-ancestor HEAD origin/odin3 || fail "HEAD is not pushed to origin/odin3"
  commit=$($G rev-parse HEAD)
  (( $(stat -f %m $apk) > $($G log -1 --format=%ct -- . ':(exclude)*.md') )) ||
    fail "APK built before HEAD's last code change"
  repo=$fork target=$commit tag=odin3-$(date +%Y%m%d-%H%M)-${commit[1,10]}
  btime=$(stat -f %m $apk)
fi

sha=$(shasum -a 256 $apk | cut -d' ' -f1)
[[ -z $check ]] || { print "ok: $pkg $vname, versionCode $vcode, ${commit[1,10]}"; exit 0 }
tmp=$(mktemp -d)
trap 'rm -rf $tmp' EXIT
gh release view $MTAG -R $OWNER/$MREPO > /dev/null 2>&1 ||
  gh release create $MTAG -R $OWNER/$MREPO --target odin3 --latest=false --title "Odin 3 : builds validées" \
    --notes "manifest.txt : les builds que l'Odin 3 installe seule à son démarrage (tools/odin3/updates)."
gh release download $MTAG -R $OWNER/$MREPO -p manifest.txt -D $tmp 2> /dev/null ||
  print '# package mode versionCode build-time sha256 size url commit label name' > $tmp/manifest.txt
prev=$(grep "^$pkg " $tmp/manifest.txt || true)
if [[ -n $prev && $mode != force ]]; then
  read -r _ _ pvcode _ psha _ _ pcommit _ <<<$prev
  [[ $psha != $sha ]] || fail "$pkg $vname is already the published build"
  (( vcode >= pvcode )) || fail "versionCode $vcode lower than the published $pvcode (--force to go back)"
  [[ $pcommit = - || $commit = - ]] || $G merge-base --is-ancestor $pcommit $commit ||
    fail "HEAD does not descend from the published ${pcommit[1,10]}: our changes would be lost (--force to go back)"
fi

name=$pkg-${vname//[^A-Za-z0-9._-]/_}.apk
cp $apk $tmp/$name
gh release create $tag -R $OWNER/$repo --target $target --latest=false --title "Odin 3 : $pkg $vname" \
  --notes "Build validée pour l'Odin 3, installée seule à son démarrage. versionCode $vcode, sha256 $sha." $tmp/$name
url=https://github.com/$OWNER/$repo/releases/download/$tag/$name
[[ $(curl -fsIL -o /dev/null -w '%{http_code}' $url) = 200 ]] || fail "$url does not answer"
entry="$pkg $mode $vcode $btime $sha $(stat -f %z $apk) $url $commit ${vname// /_}@${commit[1,10]} ${label:-$pkg}"
{ grep -v "^$pkg " $tmp/manifest.txt; print -r -- $entry } > $tmp/m
mv $tmp/m $tmp/manifest.txt
gh release upload $MTAG -R $OWNER/$MREPO --clobber $tmp/manifest.txt
print "published $pkg $vname ($mode): the console installs it at its next boot"
