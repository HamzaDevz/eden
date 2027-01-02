# pad.sh press "KEY[+KEY]@wait_s ..." | metroid SECS | dk SECS | kart SECS : on the Odin, plays its built-in pad
# (sendevent), so a slow Wi-Fi drops no press. KEY = A B X Y L R ZL ZR MINUS PLUS UP DOWN LEFT RIGHT
E=${PAD_DEV:-/dev/input/event8}; M=32767
ev() { sendevent $E $1 $2 $3; }
ax() { ev 3 0 $1; ev 0 0 0; }
code() { case $1 in A) echo 305;; B) echo 304;; X) echo 308;; Y) echo 307;; L) echo 310;; R) echo 311;; ZL) echo 312;; ZR) echo 313;; MINUS) echo 314;; PLUS) echo 315;; esac; }
key() { # KEY down(1)|up(0)
  case $1 in
  LEFT) ev 3 16 $((-$2));; RIGHT) ev 3 16 $2;; UP) ev 3 17 $((-$2));; DOWN) ev 3 17 $2;; *) ev 1 $(code $1) $2;;
  esac
}
bt() { k=$(echo $1 | tr + ' '); for i in $k; do key $i 1; done; ev 0 0 0; sleep 0.25; for i in $k; do key $i 0; done; ev 0 0 0; }
case $1 in
press) for p in $2; do bt ${p%@*}; sleep ${p#*@}; done;;
metroid) # Samus runs right, then left, jumping and shooting
  e=$(($(date +%s) + $2)); d=$M
  while [ $(date +%s) -lt $e ]; do
    ax $d; for i in 1 2 3; do bt B; sleep 0.2; bt Y; bt Y; sleep 0.1; done
    [ $d = $M ] && d=-$M || d=$M
  done; ax 0;;
dk) # runs right, jumping
  e=$(($(date +%s) + $2)); ax $M
  while [ $(date +%s) -lt $e ]; do bt B; sleep 0.7; done; ax 0;;
kart) # accelerates, steering gently both ways, throwing items
  e=$(($(date +%s) + $2)); ev 1 305 1; ev 0 0 0
  while [ $(date +%s) -lt $e ]; do
    ax 9000; sleep 0.8; ax 0; sleep 0.5; bt ZL; ax -9000; sleep 0.8; ax 0; sleep 0.5
  done; ev 1 305 0; ev 0 0 0;;
esac
