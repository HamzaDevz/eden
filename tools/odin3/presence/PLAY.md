# Rejoindre une partie sur l’Odin 3

Le lien habituel du groupe ouvre Qui joue. Sur un appareil approuvé, la carte de la console propose « Rejoindre la partie » quand le relais est disponible. La page de jeu demande un toucher pour activer le son et la manette. Une seule place à distance est disponible. Tous les appareils approuvés peuvent la prendre.

Le service de démarrage de l’Odin lance `presence.sh`. Quand ES-DE a lancé un jeu au premier plan, ce script ouvre une connexion sortante vers `/api/host`. Un jeu lancé par ADB est ignoré. Le relais se ferme à la mise en veille ou quand le jeu quitte le premier plan. La détection prend environ dix secondes. Le navigateur utilise `/api/play` pour négocier WebRTC et garde cette connexion ouverte pour que le retrait de l’appareil interrompe aussi une partie directe. Si la connexion directe échoue, la vidéo, le son et les commandes passent par le Worker sur les navigateurs compatibles WebCodecs.

## Installation et vérification

- Depuis ce dossier, déployer avec `npx wrangler deploy` sur le Worker existant. Conserver les secrets KEY et ADMIN ainsi que le nom du Worker pour garder le lien du groupe.
- Sur une Odin déjà équipée de boot.sh, de RootCmd et du fichier scrcpy-server.jar, lancer `sh deploy.sh odin` avec ANDROID_SERIAL et le chemin de Go 1.27 dans GO. Cette opération redémarre la détection sans redémarrer les manettes. Le mode temporaire de guest.sh est indépendant et doit rester arrêté.
- Pour tester, lancer un jeu depuis ES-DE, ouvrir Qui joue sur un appareil approuvé et rejoindre. Quitter le jeu doit fermer la connexion. Les journaux sont dans /data/adb/odin3/guest.log et /data/local/tmp/odin3/presence.err sur la console. Ne pas partager les fichiers de configuration et les en-têtes d’autorisation.
- Tests locaux avec Node 22 et le module ws installé, sur une instance isolée de `wrangler dev --local --port 8793` avec des valeurs de test pour KEY et ADMIN dans .dev.vars. Exécuter `node --test tests/rules.test.mjs`, puis `node --env-file=.dev.vars tests/play.mjs`.

## Vérifier les images avant le premier lancement

Sur le Mac, sélectionner l’Odin avec `ANDROID_SERIAL`, puis lancer `python3 library.py`. Le contrôle compare les fichiers de jeux, les listes ES-DE et les images de la carte. Il ne consulte pas l’historique de Qui joue. Les disques et raccourcis sont comptés séparément. Les entrées masquées, les applications Android, les émulateurs et les données de DLC PSP sont exclus.

Pour combler un manque, ajouter les visuels sous `ES-DE/quijoue/<système>/fanart/` et `ES-DE/quijoue/<système>/covers/` en reprenant le chemin relatif du jeu sans sa dernière extension. Utiliser un fichier JPG, PNG ou WebP de moins de 1 900 000 octets. Les médias d’origine restent dans `downloaded_media`. Le dossier `quijoue` de la carte contient les compléments locaux et doit être conservé avec la bibliothèque.

Après un changement de bibliothèque, `python3 library.py --install` renouvelle l’index uniquement si chaque entrée a ses deux images. Puis `sh tests/library.sh` vérifie la sélection et les signatures des images sur la console. Ces commandes ne lancent aucun jeu et ne publient aucune présence. L’index associe un titre détecté à ses images, il ne détecte pas lui-même les lancements hors ES-DE ou Eden.
