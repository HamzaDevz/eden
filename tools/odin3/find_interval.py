#!/usr/bin/env python3
# SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
# SPDX-License-Identifier: GPL-3.0-or-later
"""Where does a game set its NVN present interval (2 = capped at 30 fps)? Needs capstone. Not run on a game yet.

  find_interval.py dump <main.bin>     live main module through the game bridge (adb forward tcp:6560 tcp:6560)
  find_interval.py scan <main.bin>     code around each use of nvnWindowSetPresentInterval
"""
import re
import struct
import sys

NAMES = [b"nvnWindowSetPresentInterval", b"nvnWindowBuilderSetPresentInterval"]


def dump(path):
    from bridge import Bridge
    b = Bridge()
    b.ask("stream 0", "ok")
    info = b.ask("info", "info").split()
    print(" ".join(info))
    base = int(info[3].split("=")[1], 16)
    end = min(a for a in (int(m.rsplit("@", 1)[1], 16) for m in info[4:]) if a > base)
    with open(path, "wb") as f:
        for a in range(base, end, 0x10000):
            data = b.ask(f"read {a:#x} {min(0x10000, end - a):#x}", "mem").split()[2]
            f.write(b"\0" * min(0x10000, end - a) if data == "-" else bytes.fromhex(data))
    b.ask("stream 1", "ok")
    open(path + ".base", "w").write(f"{base:x}")


def scan(path):
    from capstone import CS_ARCH_ARM64, CS_MODE_ARM, Cs
    md = Cs(CS_ARCH_ARM64, CS_MODE_ARM)
    d = open(path, "rb").read()
    n = len(d) // 4
    w = struct.unpack(f"<{n}I", d[:n * 4])

    def refs(target):
        """Instructions whose ADRP + ADD/LDR/STR pair lands on target."""
        page, low, out = target & ~0xFFF, target & 0xFFF, []
        for i, x in enumerate(w):
            if x & 0x9F000000 != 0x90000000:
                continue
            imm = ((x >> 5 & 0x7FFFF) << 2 | x >> 29 & 3)
            imm -= (imm & 1 << 20) << 1
            if (i * 4 & ~0xFFF) + (imm << 12) != page:
                continue
            reg = x & 31
            for j in range(i + 1, min(i + 24, n)):
                y = w[j]
                if y >> 5 & 31 != reg:
                    continue
                if y & 0xFFC00000 == 0x91000000 and y >> 10 & 0xFFF == low:
                    out.append((j, "add"))
                elif y & 0xFF800000 == 0xF9000000 and (y >> 10 & 0xFFF) * 8 == low:
                    out.append((j, "ldr" if y & 0x400000 else "str"))
        return out

    def show(i, before=10, after=10):
        a = max(0, i - before) * 4
        for ins in md.disasm(d[a:(i + after) * 4], a):
            print(f"  {'>' if ins.address == i * 4 else ' '} {ins.address:#9x}  {ins.bytes.hex()}  {ins.mnemonic:6} {ins.op_str}")

    for name in NAMES:
        for m in re.finditer(re.escape(name) + b"\0", d):
            users = refs(m.start())
            print(f"== {name.decode()} @ main+{m.start():#x}, used {len(users)} time(s)")
            for i, _ in users:
                show(i, 6, 14)
                # The pointer that nvnDeviceGetProcAddress returns is stored just after: list who reads that slot.
                for ins in md.disasm(d[i * 4:(i + 14) * 4], i * 4):
                    if ins.mnemonic == "str" and ins.op_str.startswith("x0, ["):
                        print("  slot stored at", hex(ins.address))
                        break


if __name__ == "__main__":
    {"dump": dump, "scan": scan}[sys.argv[1]](sys.argv[2])
