#!/system/bin/sh
# Tells "Qui joue ?" which game is in front, every minute and at each change. Run as root by boot.sh;
# presence.conf holds the server's address, presence.header this console's token (see deploy.sh).
# ES-DE's log gives the name of what it started, whatever the emulator.
# "presence.sh install" takes the files deploy.sh pushed and starts this again, boot.sh for the next
# boot only: restarting it would cut the pads.
D=${D:-/data/adb/odin3}
L=${L:-/data/local/tmp/odin3}
if [ "$1" = install ]; then
    umask 077
    for f in presence.sh presence.conf presence.header boot.sh; do
        [ -f $L/$f ] && cp $L/$f $D/$f.new && mv -f $D/$f.new $D/$f && rm $L/$f
    done
    setsid sh $D/presence.sh < /dev/null > /dev/null 2>&1 &
    exit
fi
LOGS=/storage/FBDD-1F17/ES-DE/logs
IDLE=1200000 # a game left running with nobody at the pads for 20 min
. $D/presence.conf || exit
old=$(cat $L/presence.pid 2>/dev/null)
[ -n "$old" ] && grep -q presence.sh /proc/$old/cmdline 2>/dev/null && kill $old
echo $$ > $L/presence.pid

in_front() {
    power=$(dumpsys power | grep -E 'mWakefulness=|lastUserActivityTime=')
    case "$power" in *mWakefulness=Awake*) ;; *) return ;; esac
    idle=${power##*lastUserActivityTime=*\(}
    [ "${idle%% ms ago*}" -lt $IDLE ] 2>/dev/null || return
    app=$(dumpsys activity activities | grep ' ResumedActivity:' | head -n 1)
    app=${app#* u0 }
    app=${app%% *}
    # Eden back on its own list of games
    case "$app" in */org.yuzu.yuzu_emu.ui.main.MainActivity) return ;; esac
    echo "${app%%/*}"
}

# {"game": ..., "system": ...} for the last game ES-DE started with this app
started_with() {
    cat $LOGS/es_log.txt.bak $LOGS/es_log.txt 2>/dev/null | awk -v app="$1" '
        function quoted(s) { gsub(/\\/, "\\\\", s); gsub(/"/, "\\\"", s); return "\"" s "\"" }
        /Launching game "/ {
            sub(/\r$/, ""); sub(/.*Launching game "/, ""); at = index($0, "\" from system \"")
            game = substr($0, 1, at - 1); system_ = substr($0, at + 15)
            sub(/ \([^(]*\)"\.*$/, "", system_); sub(/"\.*$/, "", system_)
        }
        /  Package: / { sub(/\r$/, ""); if ($NF == app) found = "{\"game\":" quoted(game) ",\"system\":" quoted(system_) "}" }
        END { print found }'
}

last=none
sent=0
while :; do
    app=$(in_front)
    body=
    [ -n "$app" ] && body=$(started_with "$app")
    [ -n "$body" ] || body='{"game":null}'
    now=$(date +%s)
    if [ "$body" != "$last" ] || [ $((now - sent)) -ge 60 ]; then
        curl -fsS -m 10 -o /dev/null -H @$D/presence.header -H 'Content-Type: application/json' \
            --data-binary "$body" "$URL/api/presence" 2> $L/presence.err && last=$body && sent=$now
    fi
    sleep 10
done
