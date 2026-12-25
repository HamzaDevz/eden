#!/system/bin/sh
# guest.sh start: opens the console to one guest and prints the link to give them, new each time.
# guest.sh stop: closes it, the link is dead.
L=/data/local/tmp/odin3/guest
if [ "$1" = ipv6 ]; then
  # As root. AYN's Android drops the way out the box announces, and 5G only comes in directly over IPv6
  echo 1 > /proc/sys/net/ipv6/conf/wlan0/accept_ra_defrtr
  ping6 -c 1 -W 2 -I wlan0 ff02::2 > /dev/null
  box=$(ip -6 neigh show dev wlan0 | grep router | grep -o -m 1 '^fe80[^ ]*')
  [ -n "$box" ] && ip -6 route replace default via $box dev wlan0 table wlan0 metric 1024
  exit
fi
pkill -x cloudflared
pkill -x guest
rm -f $L/link
[ "$1" = start ] || exit 0
CLASSPATH=/data/local/tmp/odin3/rootcmd.dex app_process / RootCmd sh $L/guest.sh ipv6
setsid $L/guest -dir $L > $L/guest.log 2>&1 < /dev/null &
n=0
while [ ! -f $L/link ] && [ $n -lt 40 ]; do sleep 0.5; n=$((n + 1)); done
cat $L/link || tail -n 5 $L/guest.log
