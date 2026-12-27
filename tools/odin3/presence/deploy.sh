#!/bin/sh
# deploy.sh: builds the PC app, puts "Qui joue ?" online and prints the group's link.
# deploy.sh odin: gives the console its token and starts presence.sh there, now and at every boot.
# The link opens the group to whoever has it: its key stays in ~/.config/quijoue, never in the repository.
set -e
cd "$(dirname "$0")"
C=$HOME/.config/quijoue
L=/data/local/tmp/odin3
export WRANGLER_SEND_METRICS=false
umask 077
mkdir -p "$C"
[ -f "$C/key" ] || openssl rand -hex 16 > "$C/key"
if [ "$1" = odin ]; then
    ORIGIN=$(cat "$C/origin")
    [ -f "$C/odin" ] || printf '{"key":"%s","name":"l'\''Odin","console":true}' "$(cat "$C/key")" |
        curl -fsS "$ORIGIN/api/join" --data-binary @- | sed 's/.*"token":"\([0-9a-f]*\)".*/Authorization: Bearer \1/' > "$C/odin"
    B=$(mktemp -d)
    echo "URL=$ORIGIN" > "$B/presence.conf"
    cp "$C/odin" "$B/presence.header"
    adb push presence.sh "$B/presence.conf" "$B/presence.header" ../xboxd/boot.sh $L/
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
echo "$(cat "$C/origin")/g/$(cat "$C/key")"
