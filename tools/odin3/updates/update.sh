#!/system/bin/sh
# Run as root by boot.sh at every boot: installs the emulator builds the Mac validated and listed in
# manifest.txt (publish.sh). A build goes in only when it is newer than the installed one and that app
# is not running, with pm install -r (data, saves and settings kept), while the progress window of
# fr.odin3.update (app/) is in front: shown at once over ES-DE, later again over ES-DE left alone for
# 2 min, never over a game. The app is then started once; if it does not stay up, the previous APK goes
# back and that build is never tried again. It detaches itself: "update.sh [manifest URL]" through
# RootCmd runs it by hand.
# Manifest line: package mode versionCode build-time sha256 size url commit label name. mode "force"
# installs it even over a newer build (going back); otherwise a build installed by hand after the
# published one was built is kept.
D=/data/adb/odin3
L=/data/local/tmp/odin3
U=$D/updates
HOME_PKG=org.es_de.frontend
UI=fr.odin3.update
QUIET_MS=${QUIET_MS:-120000}
if [ "$1" != run ]; then
    setsid sh "$0" run "$@" < /dev/null > /dev/null 2>&1 &
    exit 0
fi
shift
MANIFEST=${1:-https://github.com/HamzaDevz/eden/releases/download/odin3-updates/manifest.txt}
umask 077
mkdir -p $U
log() { echo "$(date '+%m-%d %H:%M:%S') $*" >> $L/update.log; }

old=$(cat $U/pid 2>/dev/null)
[ -n "$old" ] && grep -q update.sh /proc/$old/cmdline 2>/dev/null && { log "Already running ($old)"; exit 0; }
echo $$ > $U/pid
[ "$(stat -c %s $L/update.log 2>/dev/null || echo 0)" -gt 1048576 ] && mv $L/update.log $L/update.log.1
touch $L/update.log && chmod 644 $L/update.log
touch $U/refused

installed_apk() { pm path "$1" 2>/dev/null | sed -n '1s/^package://p'; }
sha() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }
running() { ps -A -o NAME= | grep -qE "^$1(:|\$)"; }
front() {
    dumpsys activity activities | sed -n 's/.*ResumedActivity: ActivityRecord{[^ ]* [^ ]* \([^/]*\)\/.*/\1/p' | head -n 1
}
quiet_ms() { dumpsys power | sed -n 's/.*lastUserActivityTime=[0-9]* (\([0-9]*\) ms ago).*/\1/p' | head -n 1; }
crashes() { logcat -b crash -d 2>/dev/null | grep -cF "$1"; }
pm_install() { # apk package
    cat "$1" | pm install -r -d --pkg "$2" -S "$(stat -c %s "$1")" 2>&1 | tail -n 1
}
ui=$(installed_apk $UI)
title="Mise à jour de la console"
results=
# The window's state: step, percent (-1: no bar), "end" to close it 6 s later
status() {
    [ -n "$ui" ] && am broadcast -a $UI.STATUS -p $UI --es title "$title" --es step "$1" --ei pct "$2" \
        --es log "$results" ${3:+--ez end true} > /dev/null 2>&1
}
show() { [ -n "$ui" ] && am start -W -n $UI/.Main > /dev/null 2>&1; }
result() { results="${results:+$results
}$*"; }

# Waits until the window is in front, or ES-DE has been left alone for 2 min (the window then comes
# back), and the app is not running: no game is cut. Gives up after 12 h of play.
wait_idle() { # package
    while :; do
        if [ "$1" = $UI ] || ! running "$1"; then
            f=$(front)
            [ -n "$ui" ] && [ "$f" = $UI ] && return 0
            if [ "$f" = $HOME_PKG ] && [ "$(quiet_ms)" -ge $QUIET_MS ] 2>/dev/null; then
                show
                return 0
            fi
        fi
        [ $(date +%s) -ge $deadline ] && return 1
        sleep 60
    done
}

# Starts the app's launcher activity once: it must still be running 15 s later with no new crash
smoke() { # package
    comp=$(cmd package resolve-activity --brief -a android.intent.action.MAIN \
        -c android.intent.category.LAUNCHER "$1" 2>/dev/null | tail -n 1)
    case "$comp" in */*) ;; *) log "$1: no launcher activity, not started"; return 0 ;; esac
    before=$(crashes "$1")
    am start -W -n "$comp" > /dev/null 2>&1
    sleep 15
    ok=0
    running "$1" && [ "$(crashes "$1")" -le "$before" ] && ok=1
    [ "$(front)" = "$1" ] && am force-stop "$1"
    case "$(front)" in
        $UI|$HOME_PKG) ;;
        *) show || am start -a android.intent.action.MAIN -c android.intent.category.HOME > /dev/null 2>&1 ;;
    esac
    [ $ok = 1 ]
}

download() { # url file size name
    curl -fsSL --retry 3 --connect-timeout 20 --max-time 1800 -o "$2.part" "$1" 2>> $L/update.log &
    c=$!
    while kill -0 $c 2> /dev/null; do
        got=$(stat -c %s "$2.part" 2> /dev/null || echo 0)
        status "$4 : téléchargement" $(( got * 100 / ($3 + 1) ))
        sleep 2
    done
    wait $c && mv -f "$2.part" "$2"
}

# Network may come up after the boot: retried for 10 min, but an HTTP error means no manifest
n=0
until curl -fsSL --connect-timeout 20 --max-time 60 -o $U/manifest.txt "$MANIFEST" 2> /dev/null; do
    rc=$?
    n=$((n + 1))
    if [ $rc = 22 ] || [ $n -ge 20 ]; then
        log "No manifest (curl $rc): $MANIFEST"
        rm -f $U/pid
        exit 1
    fi
    sleep 30
done
log "Manifest read, $(grep -c '^[^#]' $U/manifest.txt) builds"

# The builds to install, before anything is shown
: > $U/todo
while read -r pkg mode vcode time want size url commit label name; do
    case "$pkg" in ''|'#'*) continue ;; esac
    apk=$(installed_apk "$pkg")
    [ -n "$apk" ] || continue
    [ "$(sha "$apk")" = "$want" ] && continue
    grep -q "^$pkg $want" $U/refused && continue
    cur=$(dumpsys package "$pkg" | sed -n 's/.*versionCode=\([0-9]*\).*/\1/p' | head -n 1)
    since=$(stat -c %Y "${apk%/*}")
    if [ "$mode" != force ] && { [ "$vcode" -lt "$cur" ] ||
            { [ "$vcode" -eq "$cur" ] && [ "$time" -le "$since" ]; }; }; then
        log "$pkg: installed build is newer than $label, kept"
        continue
    fi
    echo "$pkg $mode $vcode $time $want $size $url $commit $label $name" >> $U/todo
done < $U/manifest.txt
total=$(grep -c . $U/todo)
if [ "$total" = 0 ]; then
    log "Done, nothing to install"
    rm -f $U/pid
    exit 0
fi

deadline=$(( $(date +%s) + 43200 ))
[ "$(front)" = $HOME_PKG ] && show
i=0
while read -r pkg mode vcode time want size url commit label name <&3; do
    i=$((i + 1))
    name=${name:-$pkg}
    title="Mise à jour $i sur $total"
    apk=$(installed_apk "$pkg")
    have=$(sha "$apk")
    cur=$(dumpsys package "$pkg" | sed -n 's/.*versionCode=\([0-9]*\).*/\1/p' | head -n 1)
    free=$(df -k /data | awk 'NR == 2 { print $4 }')
    if [ "$free" -lt $(( size / 1024 * 3 + 524288 )) ]; then
        log "$pkg: only ${free} KB free on /data, $label left for later"
        result "… $name : plus assez de place, reportée"
        continue
    fi
    new=$U/$pkg.apk
    if [ "$(sha $new)" != "$want" ]; then
        download "$url" $new "$size" "$name"
        if [ "$(sha $new)" != "$want" ]; then
            log "$pkg: download of $label failed or does not match, retried next boot"
            result "… $name : téléchargement raté, reportée"
            rm -f $new $new.part
            continue
        fi
    fi
    status "$name : en attente" -1
    if ! wait_idle "$pkg"; then
        log "$pkg: the console stayed in use, $label left for next boot"
        result "… $name : console occupée, reportée"
        continue
    fi
    status "$name : installation" -1
    prev=$U/$pkg.prev.apk
    cp "$apk" $prev
    out=$(pm_install $new "$pkg")
    if [ "$out" != Success ] || [ "$(sha "$(installed_apk "$pkg")")" != "$want" ]; then
        log "$pkg: $label refused by pm ($out), previous build kept"
        result "✗ $name : refusée, version actuelle gardée"
        echo "$pkg $want pm" >> $U/refused
        rm -f $new $prev
        continue
    fi
    [ "$pkg" = $UI ] && show
    status "$name : vérification" -1
    if smoke "$pkg"; then
        log "$pkg: installed $label (versionCode $cur -> $vcode)"
        result "✓ $name"
    else
        back=$(pm_install $prev "$pkg")
        if [ "$back" = Success ] && [ "$(sha "$(installed_apk "$pkg")")" = "$have" ]; then
            log "$pkg: $label did not start, previous build put back"
            result "✗ $name : ne démarrait pas, ancienne version remise"
        else
            log "$pkg: $label did not start and the previous build could not go back ($back), kept in $prev"
            result "✗ $name : ne démarre pas, à réparer"
            echo "$pkg $want smoke" >> $U/refused
            rm -f $new
            continue
        fi
        echo "$pkg $want smoke" >> $U/refused
    fi
    rm -f $new $prev
done 3< $U/todo
title="Mise à jour de la console"
status "Terminé" -1 end
log "Done"
rm -f $U/pid
