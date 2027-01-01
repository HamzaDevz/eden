"""Index the Odin's ES-DE library without launching games or contacting Qui joue."""
import argparse
from collections import defaultdict
from pathlib import Path
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET

BASE = "/storage/FBDD-1F17"
DEFAULT = ".zip .7z .gb .gbc .gba .z64 .n64 .v64 .iso .cso .pbp .ngp .ngc .chd .rvz .nds .3ds .cci .nsp .xci"
KINDS = (("covers", "3dboxes"), ("fanart", "screenshots", "titlescreens", "miximages"))


def adb(*args):
    return subprocess.check_output(["adb", *args])


def collect(directory):
    def shell(cmd):
        return adb("exec-out", f"cd {BASE} && {cmd}")

    raw = shell("cd ES-DE && tar cf - gamelists/*/gamelist.xml custom_systems/es_systems.xml")
    import io
    import tarfile
    with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
        for member in archive:
            if member.isfile() and re.fullmatch(r"gamelists/[\w-]+/gamelist.xml|custom_systems/es_systems.xml", member.name):
                target = directory / member.name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(archive.extractfile(member).read())
    (directory / "roms").write_bytes(shell(
        "cd Emulations/ROMs && find . -type f ! -name systeminfo.txt ! -name '.*'"))
    for source, output in [("downloaded_media", "media"), ("quijoue", "cache")]:
        (directory / output).write_bytes(shell(
            f"cd ES-DE && if [ -d {source} ]; then cd {source} && find . -type f "
            "! -path '*/videos/*' -exec stat -c '%s %n' {} +; fi"))


def xml(path):
    # ES-DE allows an alternativeEmulator element before gameList.
    return ET.fromstring("<root>" + path.read_text().split("?>", 1)[-1] + "</root>")


def inventory(directory):
    systems = {s.findtext("name"): s for s in xml(directory / "custom_systems/es_systems.xml").iter("system")}
    files = defaultdict(list)
    for line in (directory / "roms").read_text().splitlines():
        folder, _, rel = line.removeprefix("./").partition("/")
        if rel and not any(p.startswith(".") for p in Path(rel).parts):
            files[folder].append(rel)
    for folder, paths in sorted(files.items()):
        if folder in ("androidapps", "emulators"):
            continue
        path = directory / "gamelists" / folder / "gamelist.xml"
        entries = {g.findtext("path").removeprefix("./"): g for g in xml(path).iter("game")} if path.exists() else {}
        system = systems.get(folder)
        extensions = (system.findtext("extension") if system is not None else DEFAULT).lower().split()
        prefix = system.findtext("path").removeprefix("%ROMPATH%/" + folder).strip("/") if system is not None else ""
        for rel in sorted(paths):
            if prefix and not rel.startswith(prefix + "/"):
                continue
            if prefix:
                rel = rel[len(prefix) + 1:]
            entry = entries.get(rel)
            if entry is not None and entry.findtext("hidden") == "true":
                continue
            if folder == "ps4" and rel.endswith("/eboot.bin") and not rel.endswith("-UPDATE/eboot.bin"):
                stem = rel.rsplit("/", 1)[0]
            elif folder == "ps3" and rel.endswith(".desktop"):
                stem = rel[:-8]
            elif folder == "psp" and rel.endswith("/PARAM.pbp"):
                continue  # DLC metadata
            elif Path(rel).suffix.lower() in extensions or entry is not None:
                stem = rel.rsplit(".", 1)[0]
            else:
                continue
            name = entry.findtext("name") if entry is not None else Path(stem).name
            yield folder, name or Path(stem).name, stem


def index(directory):
    available = defaultdict(set)
    for file in ("media", "cache"):
        for line in (directory / file).read_text().splitlines():
            size, _, path = line.partition(" ./")
            if path.count("/") < 2 or not 0 < int(size) < 1900000:
                continue
            folder, kind, filename = path.split("/", 2)
            stem, _, ext = filename.rpartition(".")
            if ext in ("jpg", "png", "webp", "jpeg"):
                available[folder, stem].add(kind)
    rows, gaps = [], []
    for folder, name, stem in inventory(directory):
        candidates = [stem]
        if stem.endswith(".xiso"):
            candidates.append(stem[:-5])
        if "/" in stem:
            candidates.append(stem.rsplit("/", 1)[0])
        def score(key):
            return sum(not available[folder, key].isdisjoint(kinds) for kinds in KINDS)
        chosen = max(candidates, key=score)
        if score(chosen) != 2:
            gaps.append((folder, name, sorted(available[folder, chosen])))
        if any(c in name + stem for c in "\t\r\n") or ".." in Path(stem).parts:
            raise ValueError(f"Invalid record in {folder}")
        rows.append((folder, name, stem, chosen))
    return rows, gaps


def main(directory, install):
    rows, gaps = index(directory)
    if not rows:
        raise SystemExit("Empty library")
    print(f"{len(rows)} entries, {len(set(r[0] for r in rows))} systems, {len(gaps)} incomplete")
    for gap in gaps:
        print(*gap)
    target = directory / "library.tsv"
    target.write_text("".join("\t".join(row) + "\n" for row in rows))
    if install and not gaps:
        root = BASE + "/ES-DE/quijoue"
        adb("shell", "mkdir", "-p", root)
        adb("push", str(target), root + "/library.tmp")
        adb("shell", "mv", root + "/library.tmp", root + "/library.tsv")
    if gaps:
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true", help="Install a complete index on this Odin")
    parser.add_argument("--snapshot", type=Path, help="Reuse a previously collected library")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        directory = args.snapshot or Path(temp)
        if not args.snapshot:
            collect(directory)
        main(directory, args.install)
