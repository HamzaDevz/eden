# SPDX-FileCopyrightText: Copyright 2026 Eden Emulator Project
# SPDX-License-Identifier: GPL-3.0-or-later

# keep_ours.py <old_upstream> <ours> <new_upstream> <candidate>  (exit 1 and list each line of our delta
# old_upstream..ours that the candidate merge lost or brought back, upstream's own changes allowed)
# A file upstream moved is checked at its new path. A line we had to adapt to an upstream change is
# accepted once its report line is copied into tools/odin3/keep_ours.allow in the candidate.
import re
import subprocess
import sys
from collections import Counter

base, ours, upstream, cand = sys.argv[1:5]


def git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True, errors="replace",
                          check=True).stdout


def counts(rev, path):
    r = subprocess.run(["git", "show", f"{rev}:{path}"], capture_output=True, text=True,
                       errors="replace")
    return Counter(l.strip() for l in r.stdout.splitlines()) if r.returncode == 0 else Counter()


def moves():
    fields, moved = git("diff", "-M", "--name-status", "-z", base, upstream).split("\0"), {}
    i = 0
    while i < len(fields) - 1:
        if fields[i][:1] in ("R", "C"):
            moved[fields[i + 1]] = fields[i + 2]
            i += 3
        else:
            i += 2
    return moved


moved = moves()
allowed = set(subprocess.run(["git", "show", f"{cand}:tools/odin3/keep_ours.allow"],
                             capture_output=True, text=True, errors="replace").stdout.splitlines())
paths = [p for p in git("diff", "--no-renames", "--name-only", "-z", base, ours).split("\0") if p]
problems = []
for path in paths:
    added, removed = Counter(), Counter()
    for l in git("diff", "--no-renames", "-U0", base, ours, "--", path).splitlines():
        if l[:1] in ("+", "-") and re.search(r"\w", l[1:]):
            (added if l[0] == "+" else removed)[l[1:].strip()] += 1
    now = moved.get(path, path)
    b, o, u, c = counts(base, path), counts(ours, path), counts(upstream, now), counts(cand, now)
    problems += [f"{path}: perdu   {l}" for l in added if c[l] < o[l] - max(0, b[l] - u[l])]
    problems += [f"{path}: revenu  {l}" for l in removed if c[l] > o[l] + max(0, u[l] - b[l])]
problems = [p for p in problems if p not in allowed]
print("\n".join(problems) if problems else f"ok : {len(paths)} fichiers, nos changements gardés")
sys.exit(1 if problems else 0)
