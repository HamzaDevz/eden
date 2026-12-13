# charfix.sh <jeu> [fix] : personnages WinMUGEN que MUGEN 1.0 refuse au chargement (le jeu s'arrete
# sur une erreur, y compris en mode demo sur l'ecran titre). Copie .bak-odin3 avant toute retouche.
#  - mugenversion avec des points (01.04.14, 2001.04.14...) lue comme une version > 1.0 -> 04,14,2001
#  - P2BodyDist/P2Dist sans axe ("P2BodyDist > 30"), tolere par WinMUGEN -> axe X
cd "/storage/FBDD-1F17/Emulations/ROMs/mugen/$1" || exit 1
bak() { [ -f "$1.bak-odin3" ] || cp "$1" "$1.bak-odin3"; }
for f in chars/*/*.def; do
  v=$(grep -a -i -m1 '^[[:space:]]*mugenversion' "$f" | tr -d '\r' | sed 's/;.*//; s/^[^=]*=//; s/[[:space:]]//g')
  case "$v" in ""|1.0|1.1|*,*) continue;; esac
  echo "$f: mugenversion $v"
  [ "$2" = fix ] || continue
  bak "$f"; sed -i 's/^\([[:space:]]*[Mm][Uu][Gg][Ee][Nn][Vv][Ee][Rr][Ss][Ii][Oo][Nn][[:space:]]*=\)[^;]*/\1 04,14,2001 /' "$f"
done
grep -a -i -l -E '(P2BodyDist|P2Dist)[[:space:]]*[<>=!]' chars/*/*.cns chars/*/*.cmd chars/*/*.st 2>/dev/null | while read -r f; do
  echo "$f: P2BodyDist/P2Dist sans axe"
  [ "$2" = fix ] || continue
  bak "$f"; sed -i -E 's/([Pp]2[Bb][Oo][Dd][Yy][Dd][Ii][Ss][Tt]|[Pp]2[Dd][Ii][Ss][Tt])[[:space:]]*([<>=!])/\1 X \2/g' "$f"
done
