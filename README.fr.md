# OmniLight

[English](README.md) · **Français**

Un hub local et une application web pour piloter au même endroit des lampes connectées de plusieurs marques, sans passer par le cloud. Construit avec l'aide de Claude (Anthropic).

OmniLight tourne sur un PC ou un serveur maison (Node.js ou Docker) et sert une interface web pour ordinateur et téléphone.

## Fonctionnalités

- **Lampes** : allumer, éteindre, blanc (intensité, température), couleur, avec suggestions et favoris.
- **Mode Musique** : les lampes réagissent au son joué sur un PC (pulsation sur les basses, couleurs du spectre, ambiance lente). Le son ne quitte pas le PC : seules des mesures partent au hub.
- **Cololight** : éditeur de forme, effets intégrés, vos dessins fixes ou animés (LED par LED), et des effets musicaux qui utilisent toutes les LED.
- **Programmes**, exécutés par le hub même quand l'app est fermée :
  - *mode simplifié*, comme un réveil de téléphone : minuteur, alarme, lever / coucher du soleil, cycles de semaines, fondus ;
  - *mode à blocs*, façon Scratch (Blockly) : déclencheurs, actions, attentes, conditions, signaux entre programmes.
- **Garde-fou photosensibilité** : au plus 3 éclats par seconde et par lampe, quelle que soit l'origine (interface, programmes, musique, animations).
- **Lampes injoignables** : 5 essais de reconnexion, puis un bouton ↻ pour réessayer.
- **Réglages** (roue crantée, en haut à droite) : langue (français, anglais) et thème (système, sombre, clair).

## Matériel testé

- **Ampoules AISIRER** (Wi-Fi, plateforme Tuya, protocole local 3.3), pilotées avec [tuyapi](https://github.com/codetheweb/tuyapi). D'autres ampoules Tuya qui utilisent les mêmes réglages (DP 20 à 28) peuvent fonctionner, mais n'ont pas été testées.
- **Cololight** (modèle OD_WE_QUAN, modules hexagonaux), pilotée par son protocole UDP local.

## Démarrage rapide

Node.js 18 ou plus.

```bash
npm install
cp config.example.json config.json   # puis renseigne tes lampes
npm start
```

Ouvre l'adresse affichée dans le terminal (`http://localhost:3000` sur le même PC). Pour essayer l'interface sans lampe : `npm run demo`.

## Configuration (`config.json`)

| Clé | Rôle |
|---|---|
| `devices` | Tes lampes. Tuya : `name`, `id`, `key` (clé locale), `ip`, plage `kelvin` facultative (ex. `{ "min": 2700, "max": 6500 }`). Cololight : `name`, `"type": "cololight"`, `ip`. |
| `timezone` | Fuseau horaire des programmes, ex. `Europe/Paris`. Par défaut celui du système ; **indispensable sous Docker** (UTC sinon). |
| `location` | `{ "latitude", "longitude" }` pour le lever et le coucher du soleil, calculés sur place. Sans elle, les programmes liés au soleil restent inactifs. |
| `hosts` | Noms supplémentaires sous lesquels on ouvre l'interface (ex. un domaine derrière un proxy inverse). Les adresses IP, `localhost` et le nom de la machine sont toujours acceptés ; tout autre nom est refusé. |

Donne une IP fixe à tes lampes (réservation DHCP sur la box). Au démarrage, le hub affiche son fuseau et son heure : vérifie-les.

### Récupérer la clé locale d'une ampoule Tuya

Une ampoule Tuya n'accepte que des commandes locales chiffrées avec sa *clé locale*. L'app Smart Life / Tuya Smart ne l'affiche jamais ; on l'obtient avec un compte développeur Tuya gratuit :

1. Crée un compte sur la [Tuya IoT Platform](https://iot.tuya.com) (distinct du compte de l'app).
2. *Cloud → Development → Create Cloud Project* : secteur *Smart Home*, et le centre de données qui correspond à la région de ton compte de l'app.
3. Dans le projet : *Devices → Link Tuya App Account*, puis scanne le QR code depuis l'app Smart Life / Tuya Smart (onglet *Moi*, icône de scan).
4. Note l'*Access ID* et l'*Access Secret* du projet, puis lance l'un de ces assistants : il liste chaque appareil avec son `id` et sa `key`.
   ```bash
   npx @tuyapi/cli wizard          # Node.js
   python -m tinytuya wizard       # Python (pip install tinytuya)
   ```

La clé locale change si l'ampoule est réinitialisée ou appairée de nouveau : relance l'assistant. Une ampoule Tuya n'accepte **qu'une connexion locale à la fois** : tant que le hub tourne, aucun autre outil local ne peut s'y connecter.

## Docker

```bash
cp config.example.json config.json
cp docker-compose.example.yml docker-compose.yml   # adapte-le à ton installation
mkdir -p data && sudo chown 1000:1000 data         # le hub tourne avec l'utilisateur « node » (uid 1000)
docker compose up -d --build
docker compose logs -f omnilight
```

- `config.json` est monté en lecture seule ; `data/` garde favoris, programmes, réglages de la musique, formes et dessins.
- Le fichier compose d'exemple passe par Traefik avec l'authentification d'Authentik : adapte les labels à ton propre proxy, ou publie le port 3000. Ajoute le domaine utilisé dans `hosts`.
- Le conteneur joint les lampes lui-même (Tuya en TCP, Cololight en UDP 8900) : le réseau Docker par défaut suffit, pas besoin de `network_mode: host`.
- Avec Docker 29 ou plus, il faut Traefik 3.6.1 ou plus, sinon il ne voit plus les labels des conteneurs.
- Mise à jour : `git pull`, puis `docker compose up -d --build`.

## Mode Musique

Sur la fiche d'une lampe, passe en **Musique**, choisis une ambiance, puis touche **Capter le son de ce PC** sur le PC qui joue la musique.

- Les navigateurs n'autorisent la capture du son que sur `http://localhost` ou en **HTTPS** : pour capter depuis une autre machine, sers OmniLight en HTTPS (proxy inverse).
- Le navigateur demande une entrée audio. Pour capter le son du bureau sous Linux, [Easy Effects](https://github.com/wwmm/easyeffects) fournit une source *Monitor of Easy Effects Sink* qui transporte ce que jouent les applications : choisis-la quand le navigateur la demande.
- Sans son (capture arrêtée, onglet fermé, 5 s de silence), la lampe retrouve sa lumière d'avant.
- La musique fait varier la lumière vite : un avertissement le rappelle (épilepsie photosensible), et le garde-fou s'applique.

## Sécurité

OmniLight n'a **pas de mot de passe** : quiconque joint le hub peut piloter les lampes. Il est fait pour un réseau de confiance ; protège-le selon ton installation (VLAN, VPN, proxy inverse avec authentification…). Pour le limiter à la machine elle-même : `HOST=127.0.0.1 npm start`.

Protections intégrées : les requêtes venant d'autres sites et de noms d'hôte inconnus sont refusées (DNS rebinding), les scripts ne viennent que du hub (Content-Security-Policy), et seules les pages du hub peuvent envoyer des mesures du son.

## Développement

```bash
npm test          # tests du hub
npm run test:ui   # tests de l'interface dans Chromium (demande : npm install --no-save playwright)
```

- `hub/` : serveur Node.js : lampes (`devices/`), programmes, musique, API HTTP (`http/`).
- `public/` : l'interface web (JavaScript simple, sans étape de compilation) ; `public/js/i18n/` contient les traductions.
- `shared/` : code commun aux deux (couleurs, garde-fou, catalogue musical, formes de la Cololight).
- `COLOLIGHT_LOG=1 npm start` note chaque commande envoyée à une Cololight et sa réponse.
- API HTTP : voir [docs/API.md](docs/API.md).

## Licence

GPL v3 ou plus récente ([LICENSE](LICENSE)). Police Barlow : SIL Open Font License (`public/fonts/OFL.txt`). Blockly : Apache 2.0 (`public/vendor/blockly/LICENSE.txt`).
