#!/bin/zsh
# game_ab.sh RUN sm3dw-world|sm3dw-fury|sshd-NAME NAME[:Section.key=value,...] ... : A/B of per-game INI variants on
# the TV (3D World + Bowser's Fury, Skyward Sword HD). Each variant is the live INI plus its edits, booted on
# the bench save of the scene (<TITLE>.bench-NAME, moved in and back: Eden's files are not copyable by
# adb), PRESSES ("hex@wait_s[@hold_ms]") into play, WARM s of play (pipelines built, not measured), then REC s of TV
# capture, SurfaceFlinger and poll.sh while MODE (regress_input.py) plays. The player's save, if any, is renamed away
# during the run and back after it, listing compared; the INI comes back at the end with its md5 checked.
export PATH=$HOME/Library/Android/sdk/platform-tools:$PATH
A=adb; D=${0:A:h}; T=${D:h}
PKG=com.miHoYo.Yuanshen.relWithDebInfo; SCENE=${2#*-}
case $2 in
sm3dw-world|sm3dw-fury) TID=010028600EBDA000; GAME="Super Mario 3D World + Bowser's Fury"
  ROM='Super.Mario.3D.World.%26.Bowser%27s.Fury.xci';;
sshd-*) TID=01002DA013484000; GAME='Zelda Skyward Sword HD'
  ROM='The%20Legend%20of%20Zelda%20Skyward%20Sword%20HD%20V1.0.1%20Eur%20XCi%20-%20CLC.xci';;
*) echo "scene sm3dw-world, sm3dw-fury or sshd-NAME"; exit 1;;
esac
F=/storage/emulated/0/Android/data/$PKG/files; I=$F/config/custom/$TID.ini
S=$F/nand/user/save/0000000000000000/F87F57BFCE6345060247FB61C12F5AE7/$TID
B=$S.bench-$SCENE
BOOT=${BOOT:-45}; WARM=${WARM:-20}; REC=${REC:-60}; MODE=${MODE:-roam}
PRESSES=${PRESSES:-"1@4 1@6"}
U='content://com.android.externalstorage.documents/tree/FBDD-1F17%3AEmulations%2FROMs%2Fswitch/document/FBDD-1F17%3AEmulations%2FROMs%2Fswitch%2F'$ROM
W=$T/runs/regress/$1.ini; mkdir -p $W
$A shell dumpsys activity activities | grep -q 'topResumedActivity.*EmulationActivity' && { echo "game open, not now"; exit 2; }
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
trap '[ -n "$CUR" ] && save_out; back; exit 4' INT TERM
$A push $T/poll.sh /data/local/tmp/poll.sh >/dev/null
DISP=$($A shell dumpsys SurfaceFlinger --display-id | tr -d '\r' | grep -v 'pnpId=QCM' | sed -n 's/^Display \([0-9]*\).*/\1/p' | head -1)
n=0
for v in ${@:3}; do
  n=$((n + 1)); name=${v%%:*}; edits=(); [[ $v == *:* ]] && edits=(${(s:,:)${v#*:}})
  run=$1-$n-$name; out=$T/runs/regress/$run/$TID.$SCENE; rm -rf $out; mkdir -p $out
  if [ -n "$edits" ]; then python3 $T/setini.py $W/orig.ini $W/$name.ini $edits || break; else cp $W/orig.ini $W/$name.ini; fi
  $A shell am force-stop $PKG; $A push $W/$name.ini $I >/dev/null
  save_in || break
  CUR=1
  $A logcat -c
  $A shell am start -a android.intent.action.VIEW -t application/octet-stream -d "\"$U\"" -n $PKG/org.yuzu.yuzu_emu.activities.EmulationActivity >/dev/null
  $A forward tcp:6560 tcp:6560 >/dev/null
  sleep $BOOT
  for p in ${(s: :)PRESSES}; do
    b=${p%%@*}; r=${p#*@}; w=${r%%@*}; h=${r#*@}; [ "$h" = "$r" ] && h=150
    python3 $T/bridge.py pad 0 $b 0 0 0 0 $h >/dev/null; python3 $T/bridge.py pad 0 0 0 0 0 0 50 >/dev/null; sleep $w
  done
  zsh $D/luma.sh >/dev/null; sips -Z 540 $D/tv.png --out $out/entry.png >/dev/null
  python3 $T/regress_input.py $MODE $WARM
  L=$($A shell "dumpsys SurfaceFlinger --list" | tr -d '\r' | grep -oE 'SurfaceView\[[^]]*EmulationActivity\]\(BLAST\)#[0-9]+' | head -1)
  $A shell "screenrecord ${DISP:+--display-id $DISP} --time-limit $((REC + 2)) --size 1920x1080 --bit-rate 20000000 /data/local/tmp/regress.mp4" &
  $A shell "sh /data/local/tmp/poll.sh $REC > /data/local/tmp/poll.csv" &
  python3 $T/regress_input.py $MODE $REC &
  t0=$SECONDS
  while [ $((SECONDS - t0)) -lt $REC ]; do echo @; $A shell "dumpsys SurfaceFlinger --latency '$L'"; sleep 1; done > $out/sf.txt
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
  python3 $T/regress.py analyze $out
  python3 -c "import csv,sys; r=list(csv.DictReader(open(sys.argv[1]))); m=lambda k: sum(float(x[k]) for x in r)/len(r)
print(f'gpu_busy={m(\"gpu_busy\"):.0f}% gpu_mhz={m(\"gpu_mhz\"):.0f} cpu_tmax={max(float(x[\"cpu_tmax\"]) for x in r)/1000:.0f}C gpu_tmax={max(float(x[\"gpu_tmax\"]) for x in r)/1000:.0f}C')" $out/poll.csv
  grep -h 'Report: Driver:' $out/logcat.txt | tail -1 | sed 's/.*Report: //'
  echo "== $run ${edits[*]}"
done
back
