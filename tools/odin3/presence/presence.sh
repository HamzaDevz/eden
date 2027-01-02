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
    for f in presence.sh presence.conf presence.header boot.sh qj-guest library.dex; do
        [ -f $L/$f ] && cp $L/$f $D/$f.new && mv -f $D/$f.new $D/$f && rm $L/$f
    done
    [ ! -f $D/qj-guest ] || chmod 700 $D/qj-guest
    [ ! -f $D/library.dex ] || chmod 400 $D/library.dex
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
scanner=
next_scan=0
scan_library() {
    [ -r "$D/library.dex" ] && [ -d "$ESDE" ] || return
    [ "$1" -ge "$next_scan" ] || return
    if [ -n "$scanner" ] && kill -0 "$scanner" 2>/dev/null; then return; fi
    next_scan=$(($1 + 180))
    CLASSPATH="$D/library.dex" nice -n 15 app_process / OdinLibrary "${ESDE%/*}" > "$D/library.log" 2>&1 &
    scanner=$!
}
trap 'stop_guest; [ -z "$scanner" ] || kill "$scanner" 2>/dev/null; exit' TERM INT HUP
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
                match($0, /\([[:xdigit:]]+\) \.\.\./)
                id = substr($0, RSTART + 1, RLENGTH - 6)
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
            if (length(id) == 16) sub(/}\n/, ",\"titleId\":\"" id "\"}\n", found)
            print found
        }' - "$eden" 2>/dev/null
}

# Index built by library.py. Prefer the actual Switch title ID to the launcher's name.
indexed_rom() {
    [ -s "$ESDE/quijoue/library.tsv" ] || return 1
    GAME="$2" awk -F '\t' -v platform="$1" -v id="$3" '
        function key(s) {
            gsub(/™|®|’|[[:punct:][:space:]]/, "", s)
            return tolower(s)
        }
        BEGIN { name = ENVIRON["GAME"]; wanted = key(name) }
        $1 == platform {
            if (platform == "switch" && length(id) == 16 && index(tolower($3), tolower(id))) {
                print $4; done = 1; exit
            }
            if (name == $2 || name == $3) exact = $4
            base = $3; sub(/^.*\//, "", base); sub(/ *\[.*/, "", base)
            if (key($2) == wanted || key(base) == wanted) {
                if (matchfile && matchfile != $4) ambiguous = 1
                matchfile = $4
            }
        }
        END {
            if (done) exit
            if (exact) print exact
            else if (!ambiguous && matchfile) print matchfile
            else exit 1
        }' "$ESDE/quijoue/library.tsv"
}

# ES-DE names a game's pictures after its file, which the gamelist gives: rom <folder> <name>
rom() {
    indexed_rom "$1" "$2" "${title_id:-}" && return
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

# A game opened inside Eden may have no entry in ES-DE. Look up only its numeric title ID.
nintendo() {
    [ -n "$title_id" ] || return 1
    if [ -z "$listing" ]; then
        listing=$(curl -fsS -m 4 "https://search.nintendo-europe.com/en/select?q=application_id_s:$title_id&fq=type:GAME&wt=json&fl=image_url_sq_s,image_url_h2x1_s,application_id_s&rows=1") || return 1
    fi
    case "$listing" in *\"application_id_s\":\"$title_id\"*) ;; *) return 1 ;; esac
    field=image_url_sq_s
    [ "$1" = scene ] && field=image_url_h2x1_s
    url=$(printf '%s\n' "$listing" | awk -F'"' -v key="$field" '$2 == key {print $4; exit}')
    case "$url" in https://www.nintendo.com/eu/media/images/*.jpg) ;; *) return 1 ;; esac
    [ "$1" != scene ] || url=$(echo "$url" | sed 's/_image500w\./_image1600w./')
    curl -fsS -m 6 --max-filesize 1899999 -o "$2" "$url" && [ "$(head -c 2 "$2" | od -An -tx1 | tr -d ' ')" = ffd8 ]
}

# Resolve files separately so the audit can exercise the exact live lookup without publishing a game.
picture() {
    folder=$1 file=$2
    shift 2
    case "/$folder/$file/" in */../*) return 1 ;; esac
    for media in "$@"; do
        for root in downloaded_media quijoue; do
            for ext in jpg png webp jpeg; do
                f="$ESDE/$root/$folder/$media/$file.$ext"
                [ -s "$f" ] && [ "$(wc -c < "$f")" -lt 1900000 ] || continue
                echo "$f"
                return
            done
        done
    done
    return 1
}

hang() {
    kind=$1 folder=$2 file=$3
    shift 3
    if f=$(picture "$folder" "$file" "$@"); then
        ext=${f##*.}
        [ "$ext" = jpg ] && ext=jpeg
        curl -fsS -m 60 -o /dev/null -H @$D/presence.header -H "Content-Type: image/$ext" \
            --data-binary "@$f" "$URL/api/art?kind=$kind" 2>> $L/presence.err
        return
    fi
    if [ "$folder" = switch ] && [ -n "$title_id" ]; then
        tmp=$(mktemp "$L/art.XXXXXX") || return
        if nintendo "$kind" "$tmp"; then
            curl -fsS -m 10 -o /dev/null -H @$D/presence.header -H "Content-Type: image/jpeg" \
                --data-binary "@$tmp" "$URL/api/art?kind=$kind" 2>> $L/presence.err
        fi
        rm -f "$tmp"
    fi
}

NL='
'
last=none
sent=0
while :; do
    app=$(in_front)
    found=
    [ -n "$app" ] && found=$(started_with "$app")
    body=${found%%$NL*}
    [ -n "$body" ] || body='{"game":null}'
    if [ -n "$found" ]; then share_game "${app%%/*}"; else share_game ""; fi
    now=$(date +%s)
    scan_library "$now"
    if [ "$body" != "$last" ] || [ $((now - sent)) -ge 60 ]; then
        answer=$(curl -fsS -m 10 -H @$D/presence.header -H 'Content-Type: application/json' \
            --data-binary "$body" "$URL/api/presence" 2> $L/presence.err) && last=$body && sent=$now
        case "$answer" in *'"art":true'*)
            found=${found#*$NL}
            folder=${found%%$NL*}
            game=${found#*$NL}
            listing=
            title_id=$(echo "$body" | sed -n 's/.*"titleId":"\([0-9A-Fa-f]\{16\}\)".*/\1/p' | tr A-F a-f)
            file=$(rom "$folder" "$game")
            case "$answer" in
                *'"missing":["scene"]'*) ;;
                *) hang cover "$folder" "${file:-$game}" covers 3dboxes ;;
            esac
            case "$answer" in
                *'"missing":["cover"]'*) ;;
                *) hang scene "$folder" "${file:-$game}" fanart screenshots titlescreens miximages ;;
            esac
        esac
    fi
    sleep 10
done
