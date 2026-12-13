#!/bin/zsh
# Installe Turnip v27.0.0-R3 (celui d'Eden) comme pilote adrenotools « TurnipR3 » de Winlator.
# Les jeux MUGEN 1.1 en OpenGL (Jump Ultimate Stars) restent noirs sous le pilote Qualcomm ;
# le turnip25.1.0 livré avec Winlator ne vise que l'Adreno 7xx (plantage dans getVulkanVersion).
# Le raccourci du jeu choisit le pilote seul, le conteneur 1 (Sekiro) n'est pas touché :
#   [Extra Data]
#   graphicsDriverConfig=maxDeviceMemory=0;bcnEmulationType=software;presentMode=mailbox;bcnEmulationCache=0;disablePresentWait=0;blacklistedExtensions=;syncFrame=0;vulkanVersion=1.3;version=TurnipR3;bcnEmulation=auto;resourceType=auto
export PATH=$HOME/Library/Android/sdk/platform-tools:$PATH
T=/data/local/tmp
Z=$(adb shell 'ls /storage/emulated/0/Android/data/*/files/gpu_drivers/Turnip_v27.0.0-R3.zip' | tr -d '\r' | head -1)
[ -n "$Z" ] || { echo "Turnip_v27.0.0-R3.zip introuvable"; exit 1; }
adb shell "cd $T && rm -rf odin3-r3 && mkdir odin3-r3 && unzip -q -o '$Z' -d odin3-r3" || exit 1
adb shell "cat > $T/odin3-r3.sh" <<'EOF'
D=/data/data/com.ludashi.benchmark/files/contents/adrenotools/TurnipR3
U=$(stat -c %U /data/data/com.ludashi.benchmark); C=$(stat -c %C /data/data/com.ludashi.benchmark/files/contents)
mkdir -p $D/temp; cp /data/local/tmp/odin3-r3/* $D/; chmod 700 $D $D/temp; chmod 771 $D/*.so $D/meta.json
chown -R $U:$U $D; chcon -R $C $D; md5sum $D/libvulkan_freedreno.so > /data/local/tmp/odin3-r3.out; chmod 644 /data/local/tmp/odin3-r3.out
EOF
adb shell "CLASSPATH=$T/odin3/rootcmd.dex app_process / RootCmd sh $T/odin3-r3.sh >/dev/null 2>&1; cat $T/odin3-r3.out; rm -rf $T/odin3-r3 $T/odin3-r3.sh $T/odin3-r3.out"
