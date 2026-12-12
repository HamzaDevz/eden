#!/bin/zsh
# collect.sh: puts in the console's manifest the newest build that each fork's own CI released (odin3-*
# release of HamzaDevz/<fork>, made by its odin3 workflow once the upstream merge, our changes and the
# build were checked). Each build first passes publish.sh --check against its fork at its commit, then
# the rules of publish.sh: never the published build again, never a lower versionCode, never a commit
# that drops the published one. Runs in HamzaDevz/eden's odin3-console workflow, whose token writes the
# manifest; eden publishes itself (publish.sh). Exit 1 when a fork's build was refused.
set -e
D=${0:A:h}
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
BT=$SDK/build-tools/36.1.0
OWNER=HamzaDevz MREPO=eden MTAG=odin3-updates
tmp=$(mktemp -d)
trap 'rm -rf $tmp' EXIT
gh release download $MTAG -R $OWNER/$MREPO -p manifest.txt -D $tmp
cp $tmp/manifest.txt $tmp/before.txt
status=0
refuse() { print -u2 "refused: $fork $tag: $*"; status=1 }

for fork in $(awk '!/^#/ && NF >= 4 && $2 != "-" && $2 != "'$MREPO'" { print $2 }' $D/apps.txt | sort -u); do
  tag=$(gh release list -R $OWNER/$fork -L 100 --json tagName,createdAt \
    --jq '[.[] | select(.tagName | startswith("odin3-"))] | sort_by(.createdAt) | last | .tagName // ""')
  [[ -n $tag ]] || continue
  read -r url created <<<$(gh release view $tag -R $OWNER/$fork --json assets,createdAt \
    --jq '"\([.assets[] | select(.name | endswith(".apk"))][0].url) \(.createdAt)"')
  grep -q " $url " $tmp/manifest.txt && continue
  w=$tmp/$fork
  mkdir -p $w
  curl -fsSL --retry 3 -o $w/app.apk $url || { refuse "cannot download $url"; continue }
  git clone -q --filter=blob:none --sparse https://github.com/$OWNER/$fork.git $w/src
  git -C $w/src checkout -q $tag || { refuse "no tag in the fork"; continue }
  ODIN3_PUBLISH=1 zsh $D/publish.sh --check $w/app.apk $w/src || { refuse "publish.sh --check"; continue }

  b=$($BT/aapt2 dump badging $w/app.apk)
  pkg=$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<<$b)
  vcode=$(sed -n "s/^package: .* versionCode='\([0-9]*\)'.*/\1/p" <<<$b)
  vname=$(sed -n "s/^package: .* versionName='\([^']*\)'.*/\1/p" <<<$b)
  commit=$(git -C $w/src rev-parse HEAD)
  sha=$(shasum -a 256 $w/app.apk | cut -d' ' -f1)
  prev=$(grep "^$pkg " $tmp/manifest.txt || true)
  if [[ -n $prev ]]; then
    read -r _ _ pvcode _ psha _ _ pcommit _ <<<$prev
    [[ $psha != $sha ]] || continue
    (( vcode >= pvcode )) || { refuse "versionCode $vcode lower than the published $pvcode"; continue }
    [[ $pcommit = - ]] || git -C $w/src merge-base --is-ancestor $pcommit $commit ||
      { refuse "does not descend from the published ${pcommit[1,10]}"; continue }
  fi
  entry="$pkg update $vcode $(date -u -d $created +%s) $sha $(wc -c < $w/app.apk | tr -d ' ') $url $commit ${vname// /_}@${commit[1,10]}"
  { grep -v "^$pkg " $tmp/manifest.txt; print -r -- $entry } > $tmp/m
  mv $tmp/m $tmp/manifest.txt
  print "taken: $pkg $vname from $fork $tag, the console installs it at its next boot"
done

cmp -s $tmp/before.txt $tmp/manifest.txt || gh release upload $MTAG -R $OWNER/$MREPO --clobber $tmp/manifest.txt
exit $status
