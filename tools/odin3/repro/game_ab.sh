#!/bin/zsh
# game_ab.sh RUN sm3dw-world|sm3dw-fury|sshd-NAME|dkcr-NAME|dktf-NAME|eow-NAME|md-NAME|mk-NAME|ffr-NAME NAME[:Section.key=value,...] ... : A/B of per-game INI variants on
# the TV (3D World + Bowser's Fury, Skyward Sword HD, both Donkey Kong Country). Each variant is the live INI plus its edits, booted on
# the bench save of the scene (<TITLE>.bench-NAME, moved in and back: Eden's files are not copyable by
# adb), PRESSES ("hex@wait_s[@hold_ms]", or "lx,ly@..." for the left stick) into play, WARM s of play (pipelines built, not measured), then REC s of TV
# capture, SurfaceFlinger and poll.sh while MODE (regress_input.py) plays. The player's save, if any, is renamed away
# during the run and back after it, listing compared; the INI comes back at the end with its md5 checked.
export PATH=$HOME/Library/Android/sdk/platform-tools:$PATH
A=adb; D=${0:A:h}; T=${D:h}
PKG=com.miHoYo.Yuanshen.relWithDebInfo; SCENE=${2#*-}
case $2 in
sm3dw-world|sm3dw-fury) TID=010028600EBDA000; GAME="Super Mario 3D World + Bowser's Fury"
  ROM='Super.Mario.3D.World.%26.Bowser%27s.Fury.xci';;
sshd-*) TID=01002DA013484000; GAME='Zelda Skyward Sword HD'
  ROM='The%20Legend%20of%20Zelda%20Skyward%20Sword%20HD.xci';;
dkcr-*) TID=01009D901BC56000; GAME='Donkey Kong Country Returns HD'
  ROM='Donkey%20Kong%20Country%20Returns%20HD%20%5B01009D901BC56000%5D%5Bv0%5D.nsp';;
dktf-*) TID=0100C1F0051B6000; GAME='Donkey Kong Country Tropical Freeze'
  ROM='Donkey%20Kong%20Country%20Tropical%20Freeze%20%5B0100c1f0051b6000%5D%5Bv0%5D.nsp';;
eow-*) TID=01008CF01BAAC000; GAME='Zelda Echoes of Wisdom'
  ROM='The%20Legend%20Of%20Zelda%20Echoes%20Of%20Wisdom.xci';;
md-*) TID=010093801237C000; GAME='Metroid Dread'; ROM='Metroid%20Dread.xci';;
mk-*) TID=0100152000022000; GAME='Mario Kart 8 Deluxe'; ROM='Mario%20Kart%208%20Deluxe.xci';;
ffr-*) TID=0100606026F12000; GAME='Final Fantasy Resonance'; ROM='Final%20Fantasy%20Resonance.xci';;
*) echo "scene sm3dw-world, sm3dw-fury, sshd-NAME, dkcr-NAME, dktf-NAME, eow-NAME, md-NAME, mk-NAME or ffr-NAME"; exit 1;;
esac
F=/storage/emulated/0/Android/data/$PKG/files; I=$F/config/custom/$TID.ini
S=$F/nand/user/save/0000000000000000/F87F57BFCE6345060247FB61C12F5AE7/$TID
B=$S.bench-$SCENE
case $2 in
# title, files, third file, start: in front of the Knight Academy, beside the bird statue
sshd-skyloft) : ${BOOT:=16} ${MODE:=skyloft}; : ${PRESSES:="1@4 1@5 0,-32767@1 0,-32767@1 0,-32767@1 1@3 0,-32767@1 1@8"};;
# title on its last game, resume: on the beach, in the rain
sm3dw-fury) : ${BOOT:=20}; : ${PRESSES:="1@5 1@15"};;
# title, start, join as Mario, map, walk into level 1-1
sm3dw-world) : ${BOOT:=20}; : ${PRESSES:="1@5 1@4 c0@2 1@10 0,32767@1@600 1@11"};;
# title, first file, one player: the island map, left alone
dkcr-map) : ${BOOT:=20} ${MODE:=none}; : ${PRESSES:="c0@4 1@5 1@12"};;
# title, continue the last save, close the Favorites tutorial (2 pages)
eow-*) : ${BOOT:=30}; : ${PRESSES:="1@5 1@5 1@4 2000@1 1@25 1@2 1@3"};;
# title, first file, continue: in front of the Chozo statue (Artaria). Played by the Odin itself (pad.sh)
md-*) : ${BOOT:=24}; : ${PAD:=metroid}; : ${PRESSES:="A@4 A@3 A@9"};;
# skip the demo, title, solo, Grand Prix 50cc, Mario, standard kart, Mushroom Cup: first race (the save has its Mii)
mk-*) : ${BOOT:=55}; : ${PAD:=kart}; : ${WARM:=10}
  : ${PRESSES:="A@6 L+R@6 A@6 A@6 A@6 A@5 A@5 A@6 A@5 A@6 A@22"};;
esac
BOOT=${BOOT:-45}; WARM=${WARM:-20}; REC=${REC:-60}; MODE=${MODE:-roam}
PRESSES=${PRESSES:-"1@4 1@6"}
U='content://com.android.externalstorage.documents/tree/FBDD-1F17%3AEmulations%2FROMs%2Fswitch/document/FBDD-1F17%3AEmulations%2FROMs%2Fswitch%2F'$ROM
# someone playing: anything in front but Eden's list, ES-DE or the launcher
idle() { ! $A shell dumpsys activity activities | grep topResumedActivity | grep -qvE "org.es_de.frontend|$PKG/org.yuzu.yuzu_emu.ui.main.MainActivity|[.]odinlauncher|[.]launcher3"; }
W=$T/runs/regress/$1.ini; mkdir -p $W
idle || { echo "game open, not now"; exit 2; }
$A shell am force-stop $PKG
$A shell "[ -d $B ] && [ ! -e $S.ab-keep ]" || { echo "no $B, or a kept save left behind"; exit 3; }
[ -s $W/orig.ini ] || $A pull $I $W/orig.ini >/dev/null || exit 3
O=$(md5 -q $W/orig.ini)
save_in() { $A shell "ls -lnR $S 2>&1" > $W/before.txt; $A shell "if [ -e $S ]; then mv $S $S.ab-keep || exit 1; fi; mv $B $S"; }
save_out() {
  $A shell am force-stop $PKG
  $A shell "mv $S $B && if [ -e $S.ab-keep ]; then mv $S.ab-keep $S; fi" || { echo "SAVE NOT PUT BACK"; exit 3; }
  $A shell "ls -lnR $S 2>&1" > $W/after.txt
  cmp -s $W/before.txt $W/after.txt || { echo "SAVE LISTING CHANGED"; diff $W/before.txt $W/after.txt | head; exit 3; }
}
back() {
  $A shell am force-stop $PKG; $A push $W/orig.ini $I >/dev/null
  [ "$($A shell md5sum $I | cut -c1-32)" = $O ] && echo "ini restored identical" || echo "INI NOT RESTORED"
  $A shell am start -n $PKG/org.yuzu.yuzu_emu.ui.main.MainActivity >/dev/null
}
CUR=
trap 'trap "" INT TERM HUP; [ -n "$CUR" ] && save_out; back; exit 4' INT TERM HUP
$A push $T/poll.sh /data/local/tmp/poll.sh >/dev/null; $A push $D/pad.sh /data/local/tmp/pad.sh >/dev/null
DISP=$($A shell dumpsys SurfaceFlinger --display-id | tr -d '\r' | grep -v 'pnpId=QCM' | sed -n 's/^Display \([0-9]*\).*/\1/p' | head -1)
n=0
for v in ${@:3}; do
  n=$((n + 1)); name=${v%%:*}; edits=(); [[ $v == *:* ]] && edits=(${(s:,:)${v#*:}})
  run=$1-$n-$name; out=$T/runs/regress/$run/$TID.$SCENE; rm -rf $out; mkdir -p $out
  if [ -n "$edits" ]; then python3 $T/setini.py $W/orig.ini $W/$name.ini $edits || break; else cp $W/orig.ini $W/$name.ini; fi
  idle || { echo "someone is on the console, stopped before $name"; $A push $W/orig.ini $I >/dev/null; exit 2; }
  $A shell am force-stop $PKG; $A push $W/$name.ini $I >/dev/null
  save_in || break
  CUR=1
  $A logcat -c
  $A shell am start -a android.intent.action.VIEW -t application/octet-stream -d "\"$U\"" -n $PKG/org.yuzu.yuzu_emu.activities.EmulationActivity >/dev/null
  $A forward tcp:6560 tcp:6560 >/dev/null
  sleep $BOOT
  play() { if [ -n "$PLAYERS" ]; then python3 $T/multi.py $PLAYERS $MODE $1; elif [ -n "$PAD" ]; then $A shell sh /data/local/tmp/pad.sh $PAD $1; else python3 $T/regress_input.py $MODE $1; fi; }
  if [ -n "$PLAYERS" ]; then python3 $T/multi.py $PLAYERS press "$PRESSES"; elif [ -n "$PAD" ]; then $A shell "sh /data/local/tmp/pad.sh press '$PRESSES'"; else for p in ${(s: :)PRESSES}; do
    b=${p%%@*}; r=${p#*@}; w=${r%%@*}; h=${r#*@}; [ "$h" = "$r" ] && h=150
    x=0; y=0; [[ $b == *,* ]] && { x=${b%,*}; y=${b#*,}; b=0; }
    python3 $T/bridge.py pad 0 $b $x $y 0 0 $h >/dev/null; python3 $T/bridge.py pad 0 0 0 0 0 0 50 >/dev/null; sleep $w
  done; fi
  zsh $D/luma.sh >/dev/null; sips -Z 540 $D/tv.png --out $out/entry.png >/dev/null
  play $WARM
  L=$($A shell "dumpsys SurfaceFlinger --list" | tr -d '\r' | grep -oE 'SurfaceView\[[^]]*EmulationActivity\]\(BLAST\)#[0-9]+' | head -1)
  $A shell "screenrecord ${DISP:+--display-id $DISP} --time-limit $((REC + 2)) --size 1920x1080 --bit-rate 20000000 /data/local/tmp/regress.mp4" &
  $A shell "sh /data/local/tmp/poll.sh $REC > /data/local/tmp/poll.csv" &
  play $REC &
  # sampled on the device: over a busy link one adb call per second loses frames (--latency keeps 128 of them)
  $A shell "e=\$((\$(date +%s) + $REC)); while [ \$(date +%s) -lt \$e ]; do echo @; dumpsys SurfaceFlinger --latency '$L'; sleep 1; done" > $out/sf.txt
  wait
  ALIVE=$($A shell dumpsys activity activities | grep -c 'topResumedActivity.*EmulationActivity')
  zsh $D/luma.sh >/dev/null; sips -Z 540 $D/tv.png --out $out/exit.png >/dev/null
  $A logcat -d | grep -E 'LogSettings: (M.|-C) |Fatal signal|PANIC|Assertion|rejected|Out of memory|Driver:|GPU:|PACKED' | tail -150 > $out/logcat.txt
  save_out; CUR=
  $A pull /data/local/tmp/regress.mp4 $out/ >/dev/null && $A shell rm /data/local/tmp/regress.mp4
  ffmpeg -v error -y -i $out/regress.mp4 -c copy -bsf:v h264_mp4toannexb -f h264 $out/tv.h264 && rm $out/regress.mp4
  $A pull /data/local/tmp/poll.csv $out/poll.csv >/dev/null
  printf '{"title": "%s", "name": "%s", "secs": %s, "alive": %s, "save": "bench-%s", "build": "live", "mode": "%s"}\n' \
    $TID "$GAME" $REC $ALIVE $SCENE $MODE > $out/meta.json
  python3 $T/regress.py analyze $out; [ -n "$KEEP_VIDEO" ] || rm -f $out/tv.h264
  python3 -c "import csv,sys; r=list(csv.DictReader(open(sys.argv[1]))); m=lambda k: sum(float(x[k]) for x in r)/len(r)
print(f'gpu_busy={m(\"gpu_busy\"):.0f}% gpu_mhz={m(\"gpu_mhz\"):.0f} cpu_tmax={max(float(x[\"cpu_tmax\"]) for x in r)/1000:.0f}C gpu_tmax={max(float(x[\"gpu_tmax\"]) for x in r)/1000:.0f}C')" $out/poll.csv
  grep -h 'Report: Driver:' $out/logcat.txt | tail -1 | sed 's/.*Report: //'
  echo "== $run ${edits[*]}"
done
back
