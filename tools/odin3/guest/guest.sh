#!/system/bin/sh
# guest.sh start: opens the console to one guest and prints the link to give them, new each time.
# guest.sh stop: closes it, the link is dead.
L=/data/local/tmp/odin3/guest
pkill -x cloudflared
pkill -x guest
rm -f $L/link
[ "$1" = start ] || exit 0
setsid $L/guest -dir $L > $L/guest.log 2>&1 < /dev/null &
n=0
while [ ! -f $L/link ] && [ $n -lt 40 ]; do sleep 0.5; n=$((n + 1)); done
cat $L/link || tail -n 5 $L/guest.log
