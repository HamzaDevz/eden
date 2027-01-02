# Rejoindre une partie sur l’Odin 3

Le lien habituel du groupe ouvre Qui joue. Sur un appareil approuvé, la carte de la console propose « Rejoindre la partie » quand le relais est disponible. La page de jeu demande un toucher pour activer le son et la manette. Une seule place à distance est disponible. Tous les appareils approuvés peuvent la prendre.

Le service de démarrage de l’Odin lance `presence.sh`. Quand ES-DE a lancé un jeu au premier plan, ce script ouvre une connexion sortante vers `/api/host`. Un jeu lancé par ADB est ignoré. Le relais se ferme à la mise en veille ou quand le jeu quitte le premier plan. La détection prend environ dix secondes. Le navigateur utilise `/api/play` pour négocier WebRTC et garde cette connexion ouverte pour que le retrait de l’appareil interrompe aussi une partie directe. Si la connexion directe échoue, la vidéo, le son et les commandes passent par le Worker sur les navigateurs compatibles WebCodecs.

## Installation et vérification

- Depuis ce dossier, déployer avec `npx wrangler deploy` sur le Worker existant. Conserver les secrets KEY et ADMIN ainsi que le nom du Worker pour garder le lien du groupe.
- Sur une Odin déjà équipée de boot.sh, de RootCmd et du fichier scrcpy-server.jar, lancer `sh deploy.sh odin` avec ANDROID_SERIAL et le chemin de Go 1.27 dans GO. Cette opération redémarre la détection sans redémarrer les manettes. Le mode temporaire de guest.sh est indépendant et doit rester arrêté.
- Pour tester, lancer un jeu depuis ES-DE, ouvrir Qui joue sur un appareil approuvé et rejoindre. Quitter le jeu doit fermer la connexion. Les journaux sont dans /data/adb/odin3/guest.log et /data/local/tmp/odin3/presence.err sur la console. Ne pas partager les fichiers de configuration et les en-têtes d’autorisation.
- Tests locaux avec Node 22 et le module ws installé, sur une instance isolée de `wrangler dev --local --port 8793` avec des valeurs de test pour KEY et ADMIN dans .dev.vars. Exécuter `node --test tests/rules.test.mjs`, puis `node --env-file=.dev.vars tests/play.mjs`.

## Images des nouveaux jeux

L’Odin vérifie sa carte au démarrage du service, puis environ toutes les trois minutes quand elle est éveillée. Aucun Mac ni lancement de jeu n’est nécessaire. Le traitement ne publie aucune partie. Le service existant continue de gérer la détection des parties.

Le scan parcourt les dossiers de jeux compatibles dans `Emulations/ROMs` et lit les noms ES-DE. Il ignore les entrées masquées, les fichiers temporaires `.part` et les mises à jour Switch reconnues. Les disques, dossiers de jeux et raccourcis peuvent être comptés séparément. La présence d’images ne garantit pas la détection d’un lancement hors ES-DE ou Eden.

Les médias locaux sont prioritaires. Les images trop lourdes sont recompressées dans `ES-DE/quijoue`, qui contient aussi les téléchargements et l’index. Les originaux ne sont pas modifiés. Les sources possibles incluent les images intégrées aux dossiers PS3 et PS4, Nintendo Europe pour la Switch, Libretro pour les consoles rétro et Steam pour les raccourcis Windows. Les recherches Nintendo et Steam utilisent le titre du jeu ou son identifiant. Le service ne transmet ni ROM, ni contenu des raccourcis, ni identifiants du groupe aux catalogues.

Les visuels manquants figurent dans `ES-DE/quijoue/pending.tsv`. Après une erreur réseau, le prochain essai a lieu après environ 15 minutes. Sans correspondance, le service réessaie le lendemain. Les nouvelles images locales restent détectées à chaque passage. Pour une édition rare ou un jeu maison, une image peut être ajoutée dans `ES-DE/quijoue/<système>/fanart/` ou `covers/` sous le nom du fichier de jeu sans sa dernière extension. Conserver ce dossier avec la carte.

### Contrôles de développement

- `sh tests/library.sh` vérifie les signatures des deux images sélectionnées pour chaque entrée indexée sur l’Odin.
- `sh tests/auto-library.sh` simule une copie partielle puis terminée, un fond manquant et le retrait d’un titre. Le test utilise les catalogues en ligne et un répertoire temporaire indépendant.
- `python3 library.py` donne un inventaire indépendant depuis le Mac. L’index actif est entretenu par `OdinLibrary.java` et le dernier compte rendu figure dans `/data/adb/odin3/library.log`.
