#!/bin/zsh
# live_watch.sh RUN [SECS] : measures the game somebody is playing, read only (no input, no launch, no INI or save
# touched, no video): SurfaceFlinger + poll.sh for SECS (60), one TV screenshot at each end.
export PATH=$HOME/Library/Android/sdk/platform-tools:$PATH
A=adb; D=${0:A:h}; T=${D:h}; R=${2:-60}; OUT=$T/runs/live/$1; mkdir -p $OUT
TOP=$($A shell dumpsys activity activities | grep -m1 -A1 'Intent { act=android.intent.action.VIEW' | grep -oE 'switch[^ ]*')
L=$($A shell "dumpsys SurfaceFlinger --list" | tr -d '\r' | grep -oE 'SurfaceView\[[^]]*EmulationActivity\]\(BLAST\)#[0-9]+' | head -1)
[ -n "$L" ] || { echo "no game on screen"; exit 2; }
shot() { zsh $D/luma.sh >/dev/null; sips -Z 960 $D/tv.png --out $OUT/$1.png >/dev/null; }
shot start
$A push $T/poll.sh /data/local/tmp/poll.sh >/dev/null
$A shell "sh /data/local/tmp/poll.sh $R > /data/local/tmp/poll.csv" &
t0=$SECONDS
while [ $((SECONDS - t0)) -lt $R ]; do echo @; $A shell "dumpsys SurfaceFlinger --latency '$L'"; sleep 1; done > $OUT/sf.txt
wait; shot end
$A pull /data/local/tmp/poll.csv $OUT/poll.csv >/dev/null
echo "== $1 $TOP"
python3 - $T $OUT $R <<'P'
import csv, sys
sys.path.insert(0, sys.argv[1]); import regress
print(regress.fps(sys.argv[2] + "/sf.txt", int(sys.argv[3])))
r = list(csv.DictReader(open(sys.argv[2] + "/poll.csv"))); m = lambda k: sum(float(x[k]) for x in r) / len(r)
print(f'gpu_busy={m("gpu_busy"):.0f}% gpu_mhz={m("gpu_mhz"):.0f} cpu_tmax={max(float(x["cpu_tmax"]) for x in r)/1000:.0f}C gpu_tmax={max(float(x["gpu_tmax"]) for x in r)/1000:.0f}C')
P
