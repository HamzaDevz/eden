#!/data/data/com.termux/files/usr/bin/sh
# The AIs on the Odin itself, without the Mac, and everyone's points: Eden starts this as soon as
# Smash starts and stops it when Smash quits (eden_hook.sh); were Eden killed, it stops by itself
# once the bridge stays closed 2 minutes. ~/smash-ai links to /sdcard/smash-ai, where the Mac
# pushes the models (smash_bc.py npz) through adb and touches "pause" every minute while it
# trains Ultimus against the CPU on the bridge; a pause it left more than 5 minutes ago is ignored.
sshd 2>/dev/null
cd ~/odin3 || exit 1
closed=0
while [ $closed -lt 60 ]; do
  if [ -n "$(find ~/smash-ai/pause -mmin -5 2>/dev/null)" ]; then
    closed=0
    sleep 30
    continue
  fi
  # Asked every 2 s, the recorder is there before the character select.
  if ! python -c "import socket; socket.create_connection(('127.0.0.1', 6560), 2)" 2>/dev/null; then
    closed=$((closed + 1))
    sleep 2
    continue
  fi
  closed=0
  # With ~/smash-ai/train (the Odin left to them), they also start each match and pass the
  # results; a press on someone else's controller stops that and gives the Odin back (the
  # recorder removes ~/smash-ai/train and quits a match it started). Everyone's Smash points
  # (from 1,000,000 per mode as Smash's GSP, worked out after each match against people) are
  # kept by name, shown after each person's name tag and drawn by Eden over each card on the
  # character select.
  python smash_record.py --players 8 --pad 7 --figs Ultimus,Ganon,Link,Zelda,Mac,Bowser \
    --agent ~/smash-ai/models/ultimus.npz --sparring --min-battery 0 --sync 1 \
    --points ~/smash-ai/points.json --badges ~/smash-ai/badges-points.json \
    $([ -e ~/smash-ai/train ] && echo --auto) >> ~/smash-ai/ultimus.log 2>&1
  # The Odin's storage is nearly full: matches of several (nothing trains on them) keep the last
  # 50, those the Mac takes to the PC (ultimus.sh) the last 100 while it does not.
  for d in party:50 play:100 rec:100; do
    ls -t ~/smash-ai/${d%:*}/*.txt.gz 2>/dev/null | tail -n +$((${d#*:} + 1)) | xargs rm -f
  done
  sleep 30
done
