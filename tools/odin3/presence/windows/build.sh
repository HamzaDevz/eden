#!/bin/sh
# Builds public/QuiJoue.exe on the PC, with the C# compiler every Windows has: build.sh <origin>
set -e
cd "$(dirname "$0")"
D='C:/Users/User/AppData/Local/Temp/quijoue-build'
B=$(mktemp -d)
sed "s#@ORIGIN@#$1#" QuiJoue.cs > "$B/QuiJoue.cs"
W=$(echo $D | tr / '\\')
ssh -q pc5080 "if not exist $W mkdir $W"
scp -q "$B/QuiJoue.cs" QuiJoue.ico "pc5080:$D/"
ssh -q pc5080 "cd /d $W && C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe /nologo /codepage:65001 /optimize /target:winexe /win32icon:QuiJoue.ico /r:System.Web.Extensions.dll /out:QuiJoue.exe QuiJoue.cs"
scp -q "pc5080:$D/QuiJoue.exe" ../public/
rm -r "$B"
ls -l ../public/QuiJoue.exe
