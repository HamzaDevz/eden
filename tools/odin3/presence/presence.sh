#!/system/bin/sh
# Tells "Qui joue ?" which game is in front, every minute and at each change. Run as root by boot.sh;
# presence.conf holds the server's address, presence.header this console's token (see deploy.sh).
# ES-DE's log gives the name of what it started, whatever the emulator, and its media the pictures.
# "presence.sh install" takes the files deploy.sh pushed and starts this again, boot.sh for the next
# boot only: restarting it would cut the pads.
D=${D:-/data/adb/odin3}
L=${L:-/data/local/tmp/odin3}
if [ "$1" = install ]; then
    umask 077
    for f in presence.sh presence.conf presence.header boot.sh qj-guest; do
        [ -f $L/$f ] && cp $L/$f $D/$f.new && mv -f $D/$f.new $D/$f && rm $L/$f
    done
    [ ! -f $D/qj-guest ] || chmod 700 $D/qj-guest
    setsid sh $D/presence.sh < /dev/null > /dev/null 2>&1 &
    exit
fi
ESDE=${ESDE:-/storage/FBDD-1F17/ES-DE}
IDLE=1200000 # a game left running with nobody at the pads for 20 min
. $D/presence.conf || exit
old=$(cat $L/presence.pid 2>/dev/null)
[ -n "$old" ] && grep -q presence.sh /proc/$old/cmdline 2>/dev/null && kill $old
echo $$ > $L/presence.pid

relay=
sharing=
stop_guest() {
    [ -z "$relay" ] || kill "$relay" 2>/dev/null
    relay=
    sharing=
}
trap 'stop_guest; exit' TERM INT HUP
share_game() {
    [ -x "$D/qj-guest" ] || return
    if [ -n "$relay" ] && [ "$sharing" = "$1" ] && kill -0 "$relay" 2>/dev/null; then return; fi
    stop_guest
    [ -n "$1" ] || return
    sharing=$1
    "$D/qj-guest" -group "$URL" -foreground "$sharing" -dir "$L/guest" < "$D/presence.header" > "$D/guest.log" 2>&1 &
    relay=$!
}

in_front() {
    power=$(dumpsys power | grep -E 'mWakefulness=|lastUserActivityTime=')
    case "$power" in *mWakefulness=Awake*) ;; *) return ;; esac
    idle=${power##*lastUserActivityTime=*\(}
    [ "${idle%% ms ago*}" -lt $IDLE ] 2>/dev/null || return
    # What adb started is one of our tests: nobody plays, and ES-DE's log would name another game
    app=$(dumpsys activity activities | awk '
        /\* Task\{/ { match($0, /#[0-9]+/); task = substr($0, RSTART + 1, RLENGTH - 1) }
        /launchedFromPackage=com\.android\.shell/ { test[task] = 1 }
        / ResumedActivity:/ && !front { front = $0 }
        END {
            match(front, / t[0-9]+/); task = substr(front, RSTART + 2, RLENGTH - 2)
            sub(/.* u0 /, "", front); sub(/ .*/, "", front)
            if (!(task in test)) print front
        }')
    # Eden back on its own list of games
    case "$app" in */org.yuzu.yuzu_emu.ui.main.MainActivity) return ;; esac
    echo "$app"
}

# The game loaded by Eden or launched by ES-DE: {"game": ..., "system": ...}, then its folder and its name
started_with() {
    package=${1%%/*}
    eden=/dev/null
    case "$1" in
        */org.yuzu.yuzu_emu.activities.EmulationActivity)
            eden=${ANDROID_DATA_ROOT:-/storage/emulated/0/Android/data}/$package/files/log/eden_log.txt
            [ -r "$eden" ] || eden=/dev/null ;;
    esac
    cat "$ESDE/logs/es_log.txt.bak" "$ESDE/logs/es_log.txt" 2>/dev/null | awk -v app="$package" '
        function quoted(s) { gsub(/\\/, "\\\\", s); gsub(/"/, "\\\"", s); return "\"" s "\"" }
        function result(title, platform, dir) {
            return "{\"game\":" quoted(title) ",\"system\":" quoted(platform) "}\n" dir "\n" title
        }
        FILENAME != "-" {
            # Eden can change games without a new launch or Android intent.
            if (/ Core <Info> .*core\/core\.cpp:[0-9]+:Load: Loading .* \([[:xdigit:]]+\) \.\.\./) {
                sub(/^.*:Load: Loading /, ""); sub(/ \([[:xdigit:]]+\) \.\.\..*$/, "")
                loaded = $0
            }
            next
        }
        /Launching game "/ {
            sub(/\r$/, ""); sub(/.*Launching game "/, ""); at = index($0, "\" from system \"")
            game = substr($0, 1, at - 1); system_ = folder = substr($0, at + 15)
            sub(/\)"\.*$/, "", folder); sub(/.*\(/, "", folder)
            sub(/ \([^(]*\)"\.*$/, "", system_); sub(/"\.*$/, "", system_)
        }
        /  Package: / { sub(/\r$/, ""); if ($NF == app) {
            found = result(game, system_, folder)
            label = game
        } }
        END {
            # Keep the catalogue spelling for artwork and history.
            key = loaded
            gsub(/[[:space:]]/, "", key); gsub(/[[:space:]]/, "", label)
            if (loaded != "" && key != label) found = result(loaded, "Nintendo Switch", "switch")
            print found
        }' - "$eden" 2>/dev/null
}

# ES-DE names a game's pictures after its file, which the gamelist gives: rom <folder> <name>
rom() {
    GAME=$2 awk '
        function plain(s) {
            sub(/^[^>]*>/, "", s); sub(/<\/.*/, "", s)
            gsub(/&lt;/, "<", s); gsub(/&gt;/, ">", s); gsub(/&quot;/, "\"", s); gsub(/&apos;/, "\047", s); gsub(/&amp;/, "\\&", s)
            return s
        }
        /<path>/ { path = plain($0) }
        /<name>/ && plain($0) == ENVIRON["GAME"] { sub(/^\.\//, "", path); sub(/\.[^.\/]*$/, "", path); print path; exit }
    ' $ESDE/gamelists/$1/gamelist.xml 2>/dev/null
}

# hang <cover|scene> <folder> <file> <kinds of media, best first>: sends the first one the server can hold
hang() {
    kind=$1 folder=$2 file=$3
    shift 3
    for media in "$@"; do
        for ext in jpg png webp jpeg; do
            f="$ESDE/downloaded_media/$folder/$media/$file.$ext"
            [ -f "$f" ] && [ "$(wc -c < "$f")" -lt 1900000 ] || continue
            [ $ext = jpg ] && ext=jpeg
            curl -fsS -m 60 -o /dev/null -H @$D/presence.header -H "Content-Type: image/$ext" \
                --data-binary "@$f" "$URL/api/art?kind=$kind" 2>> $L/presence.err
            return
        done
    done
}

NL='
'
last=none
hung=
sent=0
while :; do
    app=$(in_front)
    found=
    [ -n "$app" ] && found=$(started_with "$app")
    body=${found%%$NL*}
    [ -n "$body" ] || body='{"game":null}'
    if [ -n "$found" ]; then share_game "${app%%/*}"; else share_game ""; fi
    now=$(date +%s)
    if [ "$body" != "$last" ] || [ $((now - sent)) -ge 60 ]; then
        answer=$(curl -fsS -m 10 -H @$D/presence.header -H 'Content-Type: application/json' \
            --data-binary "$body" "$URL/api/presence" 2> $L/presence.err) && last=$body && sent=$now
        if [ "$body" != "$hung" ]; then
            case "$answer" in *'"art":true'*)
                hung=$body
                found=${found#*$NL}
                folder=${found%%$NL*}
                game=${found#*$NL}
                file=$(rom "$folder" "$game")
                hang cover "$folder" "${file:-$game}" covers 3dboxes
                hang scene "$folder" "${file:-$game}" fanart screenshots titlescreens
            esac
        fi
    fi
    sleep 10
done
