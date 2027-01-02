#!/bin/sh
# deploy.sh: builds the PC app, puts "Qui joue ?" online and prints the group's link.
# deploy.sh odin: gives the console its token and starts presence.sh there, now and at every boot.
# deploy.sh people: everyone in the group, their devices and the requests, with their ids.
# deploy.sh owner|accept|refuse|remove <id>: who accepts the others, and what they do from the app.
# The link lets whoever has it ask to come in, "admin" does all the owner can: both stay in ~/.config/quijoue,
# never in the repository.
set -e
cd "$(dirname "$0")"
C=$HOME/.config/quijoue
L=/data/local/tmp/odin3
export WRANGLER_SEND_METRICS=false
umask 077
mkdir -p "$C"
[ -f "$C/key" ] || openssl rand -hex 16 > "$C/key"
[ -f "$C/admin" ] || openssl rand -hex 24 > "$C/admin"
admin() {
    printf 'Authorization: Bearer %s' "$(cat "$C/admin")" | curl -fsS -H @- "$(cat "$C/origin")/api/$1" --data-binary "$2"
}
case "$1" in people|owner|accept|refuse|remove)
    admin "$1" "{\"id\":\"$2\"}"
    echo
    exit
esac
if [ "$1" = odin ]; then
    ORIGIN=$(cat "$C/origin")
    [ -f "$C/odin" ] || admin console '{"name":"l'\''Odin"}' | sed 's/.*"token":"\([0-9a-f]*\)".*/Authorization: Bearer \1/' > "$C/odin"
    B=$(mktemp -d)
    echo "URL=$ORIGIN" > "$B/presence.conf"
    cp "$C/odin" "$B/presence.header"
    sh build-library.sh "$B/library.dex"
    sh ../guest/build-group.sh "$B/qj-guest"
    adb shell test -s "$L/guest/scrcpy-server.jar" || { echo "Install the guest capture jar first (guest/build.sh)" >&2; exit 1; }
    adb push "$B/qj-guest" "$B/library.dex" presence.sh "$B/presence.conf" "$B/presence.header" ../xboxd/boot.sh $L/
    rm -r "$B"
    adb shell "CLASSPATH=$L/rootcmd.dex app_process / RootCmd sh $L/presence.sh install"
    exit
fi
# The address comes with the first deploy, and the PC app is built with it
[ -f "$C/origin" ] || npx --yes wrangler deploy | tee /dev/stderr | grep -o 'https://[a-z0-9.-]*workers\.dev' | head -n 1 > "$C/origin"
[ -s "$C/origin" ] || { rm "$C/origin"; exit 1; }
sh windows/build.sh "$(cat "$C/origin")"
npx --yes wrangler deploy
npx --yes wrangler secret put KEY < "$C/key"
npx --yes wrangler secret put ADMIN < "$C/admin"
echo "$(cat "$C/origin")/g/$(cat "$C/key")"
