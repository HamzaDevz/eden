#!/system/bin/sh
# Run as root at every boot by AYN's pservice through /data/boot_start.sh: keeps xboxd running and
# records the dock's link, and starts update.sh (tools/odin3/updates). "boot.sh install", run by
# build.sh or updates/install.sh through RootCmd, installs the files they pushed and restarts
# everything when xboxd or boot.sh changed, so nothing has to be run by hand on the console.
D=/data/adb/odin3
L=/data/local/tmp/odin3
FIRMWARE=/data/media/0/Android/data/com.miHoYo.Yuanshen.relWithDebInfo/files/xbox_dongle
umask 022
mkdir -p $L && chown shell:shell $L
log() { echo "$(date '+%m-%d %H:%M:%S') $*" >> $L/boot.log; }

if [ "$1" = install ]; then
    mkdir -p $D
    restart=
    for f in xboxd boot.sh update.sh panelreset.dex; do
        [ -f $L/$f ] || continue
        cmp -s $L/$f $D/$f || case $f in xboxd|boot.sh) restart=1 ;; esac
        cp $L/$f $D/$f.new && mv -f $D/$f.new $D/$f && rm $L/$f
    done
    for f in $FIRMWARE/xone_dongle_*.bin; do
        [ -f "$f" ] && [ ! -f "$D/${f##*/}" ] && cp "$f" $D/
    done
    chown -R root:root $D
    chmod -R go-rwx $D
    echo "sh $D/boot.sh" > /data/boot_start.sh
    chmod 700 /data/boot_start.sh
    log "Installed xboxd $(md5sum $D/xboxd | cut -c1-8), update.sh $(md5sum $D/update.sh 2>/dev/null | cut -c1-8)"
    # A new update.sh alone is picked up at the next boot: the pads stay connected
    [ -n "$restart" ] && exec sh $D/boot.sh
    exit 0
fi
if [ "$1" != run ]; then
    setsid sh "$0" run < /dev/null > /dev/null 2>&1 &
    exit 0
fi

# Replace the copy started before, xboxd and the recorders with it
old=$(cat $L/boot.pgid 2>/dev/null)
[ -n "$old" ] && grep -q boot.sh /proc/$old/cmdline 2>/dev/null && kill -TERM -- -$old
pkill -x xboxd
# The old one lets go of the adapter first: started alongside, the new one failed to load its firmware
n=0; while pgrep -x xboxd > /dev/null && [ $n -lt 50 ]; do sleep 0.1; n=$((n + 1)); done
echo $$ > $L/boot.pgid
until [ "$(getprop sys.boot_completed)" = 1 ]; do sleep 2; done
log "Started"
# The DualShock 4s dropped in sniff mode once the console became central (Mario Party 4, 12/20): the
# interop list keeps them out of it. The stack reads it only as it starts, and takes address
# prefixes of 3 or 4 bytes only, so a list it lost restarts Bluetooth once, at boot
SNIFF_OFF="1c:a0:b8:e9 70:20:84:77"
I=/data/misc/bluedroid/interop_database_dynamic.conf
missing=
for a in $SNIFF_OFF; do grep -qi "^$a " $I 2>/dev/null || missing=1; done
if [ -n "$missing" ] && [ "$(cut -d. -f1 /proc/uptime)" -lt 900 ]; then
    cmd bluetooth_manager disable > /dev/null
    cmd bluetooth_manager wait-for-state:STATE_OFF > /dev/null
    { echo "[INTEROP_DISABLE_SNIFF]"; for a in $SNIFF_OFF; do echo "$a = Address_Based"; done; } > $I
    chown bluetooth:bluetooth $I
    chmod 660 $I
    chcon u:object_r:bluetooth_data_file:s0 $I
    cmd bluetooth_manager enable > /dev/null
    log "Sniff kept off for the DualShock 4s, Bluetooth restarted"
fi
# The published emulator builds (tools/odin3/updates), at boot only: a restart by "boot.sh install"
# leaves the console alone. update.sh detaches into its own session, so a restart does not cut an install
[ -f $D/update.sh ] && [ "$(cut -d. -f1 /proc/uptime)" -lt 900 ] && sh $D/update.sh
# Tells the group which game is on (tools/odin3/presence)
[ -f $D/presence.sh ] && setsid sh $D/presence.sh < /dev/null > /dev/null 2>&1 &

# MUGEN through Winlator: "<game>.odin3.exe" leaves .odin3-exit when the game quits, where Winlator
# would reopen its own menu: Winlator is stopped instead and ES-DE comes back. Watched below FUSE,
# removed through it: a removal behind FUSE's back leaves it unable to create the file again
M=/mnt/media_rw/FBDD-1F17/Emulations/ROMs/mugen
X=/storage/FBDD-1F17/Emulations/ROMs/mugen/.odin3-exit
while :; do
    rm -f $X
    [ -d $M ] && inotifyd - $M:n | while read -r event dir name; do
        [ "$name" = .odin3-exit ] || continue
        rm -f $X
        am force-stop com.ludashi.benchmark
        log "MUGEN quit, Winlator stopped"
    done
    sleep 30
done &

while :; do
    [ "$(stat -c %s $L/xboxd.log 2>/dev/null || echo 0)" -gt 2097152 ] && mv $L/xboxd.log $L/xboxd.log.1
    echo "$(date '+%m-%d %H:%M:%S') I Launching xboxd" >> $L/xboxd.log
    $D/xboxd $D >> $L/xboxd.log 2>&1 < /dev/null
    echo "$(date '+%m-%d %H:%M:%S') E xboxd exited with $?" >> $L/xboxd.log
    sleep 2
done &

# ES-DE keeps the screen on for good: woken by its charger on 12/26, the console played game previews
# until someone noticed. Asleep after 10 min untouched there, except on the TV, whose dock does not
# always give the picture back after a sleep
while :; do
    sleep 60
    [ "$(cat /sys/class/drm/card0-DP-1/status)" = connected ] && continue
    power=$(dumpsys power | grep -E 'mWakefulness=|lastUserActivityTime=')
    idle=${power##*lastUserActivityTime=*\(}
    idle=${idle%% ms ago*}
    case "$power" in *mWakefulness=Awake*) ;; *) continue ;; esac
    [ "$idle" -ge 600000 ] 2>/dev/null || continue
    dumpsys activity activities | grep -q 'ResumedActivity:.*org\.es_de\.frontend' || continue
    input keyevent SLEEP
    log "Untouched for $((idle / 60000)) min in ES-DE, asleep"
done &

# Woken with the TV connected, SurfaceFlinger can keep the synthetic vsync it has while the screen is
# off: it skips 200 ms twice a second, and the apps get the stick moves only on a vsync (Cemu, 01/01).
# Tried once per wake, the TV goes black for a second
seen=
while :; do
    sleep 5
    case "$(dumpsys SurfaceFlinger --events | head -n 1)" in *synthetic*) ;; *) seen=; continue ;; esac
    dumpsys power | grep -q mWakefulness=Awake || { seen=; continue; }
    seen=$((seen + 1))
    [ $seen = 2 ] || continue
    CLASSPATH=$D/panelreset.dex app_process / PanelReset > /dev/null 2>&1
    sleep 1
    log "Synthetic vsync while awake, screens reset: $(dumpsys SurfaceFlinger --events | head -n 1 | cut -c1-120)"
done &

# The dock's link, to understand each time the TV stays black: the kernel only keeps about an hour
[ "$(stat -c %s $L/dock.log 2>/dev/null || echo 0)" -gt 2097152 ] && mv $L/dock.log $L/dock.log.1
dmesg -w | grep --line-buffered -v -e audit -e '(O)' | grep --line-buffered -iE 'dp_display|altmode|ucsi|typec|dwc3|xhci|hdcp|usb [0-9]' | while read -r line; do
    echo "$(date '+%m-%d %H:%M:%S') k $line"
done >> $L/dock.log &
logcat -b system -T 1 -v time -s UsbPortManager:I DisplayDeviceRepository:I | awk '
/USB port changed/ {
    c = $0; sub(/.*connected=/, "", c); sub(/,.*/, "", c)
    p = $0; sub(/.*currentPowerRole=/, "", p); sub(/,.*/, "", p)
    d = $0; sub(/.*currentDataRole=/, "", d); sub(/,.*/, "", d)
    print $1 " " $2 " port connected=" c " power=" p " data=" d; fflush(); next }
/Display device added/ { print $1 " " $2 " hdmi added"; fflush(); next }
/Display device removed/ { print $1 " " $2 " hdmi removed"; fflush() }' >> $L/dock.log &
P=/sys/class/typec/port0
S=/sys/class/power_supply
last=
while :; do
    if [ -e $P-partner ]; then
        partner="dock pd=$(cat $P-partner/supports_usb_power_delivery)"
    else
        partner=none
    fi
    state="dp=$(cat /sys/class/drm/card0-DP-1/status) partner=$partner data=$(cat $P/data_role)\
 power=$(cat $P/power_role) usbrole=$(cat /sys/class/usb_role/a600000.ssusb-role-switch/role)\
 usbdev=$(ls /sys/bus/usb/devices | wc -l)"
    if [ "$state" != "$last" ]; then
        echo "$(date '+%m-%d %H:%M:%S') $state bat=$(cat $S/battery/capacity)%" >> $L/dock.log
        last=$state
    fi
    sleep 2
done
