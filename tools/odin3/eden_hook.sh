#!/data/data/com.termux/files/usr/bin/sh
# Run by Eden (TermuxHook) for Smash only: "start" as soon as it starts and every minute while it
# plays, "stop" when it quits. The AIs and everyone's points live as long as the game: started
# with it (this Termux task, which keeps Termux in the foreground, also again after Android
# killed Termux for the game's memory, 11/11), stopped with it, and Termux with them.
if [ "$1" = stop ]; then
  pgrep -f termux_ultimus.sh >/dev/null || exit 0
  echo "$(date '+%F %T') Smash quit, the AIs and the points stop" >> ~/smash-ai/ultimus.log
  pkill -f termux_ultimus.sh
  pkill -f smash_record.py
  exit 0
fi
pgrep -f termux_ultimus.sh >/dev/null && exit 0
echo "$(date '+%F %T') Smash started, the AIs and the points start" >> ~/smash-ai/ultimus.log
exec sh ~/odin3/termux_ultimus.sh >/dev/null 2>&1 </dev/null
