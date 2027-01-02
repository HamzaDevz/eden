# SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
# SPDX-License-Identifier: GPL-3.0-or-later

# multi.py <n> press "KEY[+KEY][:players]@wait_s[@hold_ms] ..." | <mode> <seconds> : players 1 to n by the game bridge, their
# controllers plugged in first. Players are 1-based ("A:1@2", "L+R:2,3@1"); without them everybody presses.
# SU, SD, SL, SR push the left stick.
#   kart   accelerates, each weaving at its own pace, items thrown (Mario Kart 8, auto-steering on)
#   run    right all the way with a jump now and then (Donkey Kong, 3D World)
#   up     as run, but into the screen (stick up)
#   roam   each walks in a circle of its own, jumping
#   spin   as roam in small circles, without walking off a ledge
import math, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bridge

KEYS = dict(A=1, B=2, X=4, Y=8, L=0x40, R=0x80, ZL=0x100, ZR=0x200, PLUS=0x400, MINUS=0x800, LEFT=0x1000, UP=0x2000,
            RIGHT=0x4000, DOWN=0x8000)
STICK = dict(SU=(0, 32767), SD=(0, -32767), SL=(-32767, 0), SR=(32767, 0))


def kart(p, t):
    go = 0 if t % 6 > 5.85 else 1  # let go now and then: the results screens want a new press
    return go | (0x100 if int(t * 2 + p) % 9 == 0 else 0), int(12000 * math.sin(t * (0.9 + 0.2 * p) + p)), 0


def run(p, t):
    return (2 if (t + 0.3 * p) % 1.1 < 0.4 else 0), 32767, 0


def up(p, t):
    b, x, _ = run(p, t)
    return b, int(9000 * math.sin(t + p)), x


def roam(p, t):
    a = 2 * math.pi * t / 4 + p * math.pi / 2
    return (2 if (t + 0.3 * p) % 1.3 < 0.3 else 0), int(32767 * math.cos(a)), int(32767 * math.sin(a))


def spin(p, t):
    a = 2 * math.pi * t / 1.2 + p * math.pi / 2
    return (2 if (t + 0.3 * p) % 1.3 < 0.3 else 0), int(32767 * math.cos(a)), int(32767 * math.sin(a))


def main():
    n = int(sys.argv[1]); b = bridge.Bridge(); pads = range(n)
    for p in pads:
        if not b.plug(p):
            print(f"player {p + 1} not plugged")
    if sys.argv[2] == "press":
        for step in sys.argv[3].split():
            keys, wait, *hold = step.split("@"); keys, _, who = keys.partition(":")
            who = [int(p) - 1 for p in who.split(",")] if who else pads
            keys = keys.split("+"); mask = sum(KEYS.get(k, 0) for k in keys)
            stick = next((STICK[k] for k in keys if k in STICK), (0, 0))
            for p in who:
                b.pad(p, mask, *stick)
            time.sleep(int(hold[0]) / 1000 if hold else 0.2)
            for p in who:
                b.pad(p)
            time.sleep(float(wait))
    else:
        f = {"kart": kart, "run": run, "up": up, "roam": roam, "spin": spin}[sys.argv[2]]; start = time.time()
        while (t := time.time() - start) < float(sys.argv[3]):
            try:
                for p in pads:
                    b.pad(p, *f(p, t))
            except OSError:
                time.sleep(0.3); b = bridge.Bridge()
            time.sleep(0.05)
    for p in pads:
        b.pad(p); b.release(p)


if __name__ == "__main__":
    main()
