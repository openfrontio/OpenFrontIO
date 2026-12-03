# GrosFront : héberger le serveur privé

GrosFront est un fork d'OpenFront. Ce dossier contient tout ce qu'il faut pour le
faire tourner sur un serveur à toi, avec HTTPS, pour toi et tes amis.

> **Sur un Raspberry Pi chez toi ?** Suis plutôt [`pi/README.md`](pi/README.md) :
> l'image est compilée par GitHub et le site passe par un tunnel Cloudflare,
> sans ouvrir de port sur ta box. Le guide ci-dessous (Caddy, compilation sur
> la machine) reste valable pour un VPS.

## Ce qui marche et ce qui ne marche pas

OpenFront a deux parties côté serveur :

1. **Le serveur de jeu** (ce dépôt, `src/server/`) : lobbies, WebSocket, relais
   des actions. Il est open source, on l'héberge nous-mêmes.
2. **L'API** (`api.openfront.io`) : comptes, connexion Discord/Google, stats,
   classement, skins, boutique, clans, matchmaking classé. Elle est **fermée**
   et n'est pas dans le dépôt. On ne l'a pas.

On fait donc tourner le serveur avec `GAME_ENV=dev`, le mode qui n'a pas besoin
de l'API : tout le monde joue en invité (pseudo libre), sans compte.

| Fonction                                                      | Statut          |
| ------------------------------------------------------------- | --------------- |
| Créer un lobby privé et le partager par lien                  | ✅              |
| Lobbies publics                                               | ✅              |
| Solo contre les bots / nations                                | ✅              |
| Toutes les cartes, tous les modes, équipes                    | ✅              |
| Comptes, connexion, stats, classement, skins, boutique, clans | ❌ (API fermée) |

## Fonctionnalités ajoutées par GrosFront

### Aéroports (fin de partie)

- **Aéroport** : bâtiment cher (2 M, puis +1,5 M par aéroport, plafond 8 M).
  Portée de 150 cases au niveau 1, +50 par niveau. Améliorable comme les
  autres bâtiments.
- **Avions de commerce** : partent tout seuls vers les aéroports des autres
  joueurs dans la portée. À l'arrivée, l'envoyeur et le destinataire gagnent
  chacun 1,5× ce que rapporterait un bateau de commerce sur la même distance.
- **Parachutistes** : clic droit sur une case ennemie ou neutre dans la portée
  d'un de tes aéroports → icône parachute. Envoie le ratio de troupes
  d'attaque ; 10 % meurent au saut ; 3 avions en vol max.
- **Avions de chasse** : menu de construction (près d'un aéroport). Ils
  patrouillent, se sélectionnent et se déplacent comme les navires de guerre
  (uniquement dans la portée de tes aéroports) et abattent les avions de
  commerce et de parachutistes ennemis. Sans aéroport, ils s'écrasent.
- Les SAM ne tirent pas sur les avions.

Les réglages (prix, portée, vitesse, dégâts) sont dans
`packages/engine/src/configuration/EngineConfig.ts` (section « GrosFront ») et
`packages/engine-lib/src/configuration/Config.ts` (`airportRange`).
Les icônes et sprites se régénèrent avec `python selfhost/gen_air_assets.py .`.

### À faire

- IA des nations : elles construisent des aéroports et commercent, mais
  n'envoient pas encore de parachutistes ni de chasseurs
  (TODO dans `packages/engine/src/execution/nation/NationStructureBehavior.ts`).

## Ce qu'il te faut

- Un **VPS Linux** (Ubuntu 24.04 par ex.). 2 vCPU et 2 à 4 Go de RAM suffisent
  pour un groupe d'amis. Exemples : Hetzner CX22 (~4 €/mois), OVH, Scaleway.
  La simulation tourne dans le navigateur des joueurs ; le serveur ne fait que
  relayer, donc il consomme peu.
  Le **build** de l'image est plus gourmand : avec moins de 4 Go de RAM,
  ajoute du swap (voir plus bas).
- Un **nom de domaine** qui pointe vers l'IP du serveur (enregistrement `A`).
  Un sous-domaine gratuit marche : DuckDNS (`grosfront.duckdns.org`) par ex.
- **Un second enregistrement `A`** pour `api.` + ton domaine (par ex.
  `api.grosfront.duckdns.org`), vers la même IP. Sans lui, « Créer » et
  « Rejoindre » restent grisés.
- Les ports **80 et 443** ouverts.

## Installation (une fois)

Sur le serveur :

```bash
# Docker
curl -fsSL https://get.docker.com | sh

# Pare-feu (si ufw est actif)
sudo ufw allow OpenSSH && sudo ufw allow 80 && sudo ufw allow 443/tcp && sudo ufw allow 443/udp

# Swap de 4 Go si le serveur a peu de RAM (le build en a besoin)
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Le code (ton fork)
git clone https://github.com/<ton-pseudo>/grosfront.git
cd grosfront/selfhost
cp env.example .env
nano .env          # mets ton domaine dans SITE_DOMAIN

docker compose up -d --build
```

Le premier build prend plusieurs minutes. Ensuite ouvre `https://ton-domaine` :
Caddy obtient le certificat HTTPS tout seul.

## Mettre à jour après un changement

```bash
cd grosfront && git pull
cd selfhost && docker compose up -d --build
```

Les parties en cours sont coupées pendant le redémarrage : fais-le entre deux
parties.

## Commandes utiles

```bash
docker compose logs -f game     # logs du jeu
docker compose logs -f caddy    # logs HTTPS / certificat
docker compose ps               # état
docker compose down             # tout arrêter
```

## Garder le site entre amis

Le mode `dev` accepte n'importe qui qui connaît l'adresse. Pour réserver le site
à tes amis, active le mot de passe commun dans `selfhost/Caddyfile` (bloc
`basic_auth`, les instructions sont dedans), puis `docker compose up -d`.

## Licence : ce que tu dois respecter

- Le code est sous **AGPL v3**. Comme tes amis utilisent le jeu par le réseau,
  ils doivent pouvoir obtenir le code source de ta version. Le plus simple :
  garder ton fork **public sur GitHub** et faire pointer le lien « GitHub » du
  pied de page vers lui (`src/client/components/Footer.ts`).
- Garde la mention **« © OpenFront and Contributors »** (pied de page, écran de
  chargement). La licence l'exige.
- N'appelle pas ta version « OpenFront » et ne laisse pas croire qu'elle est
  officielle. C'est pour ça que le titre est « GrosFront ».
- Les fichiers de `proprietary/` (logo, police, musiques) appartenaient à
  OpenFront Inc. et ne sont pas libres : ils ont été remplacés par des
  placeholders. Mets-y tes propres fichiers (mêmes noms) si tu veux, jamais
  les originaux.
- Les assets de `resources/` sont en CC BY-SA 4.0 : utilisables, avec
  attribution à OpenFront.

## Récupérer les nouveautés d'OpenFront

Le dépôt d'origine est configuré comme remote `upstream` :

```bash
git fetch upstream
git merge upstream/main     # résous les conflits s'il y en a
```

Les assets remplacés gardent les mêmes noms de fichiers. Si un merge les
réécrit avec les originaux, relance :

```bash
pip install pillow fonttools
python selfhost/gen_placeholder_assets.py . GrosFront
```

(ou remets tes propres fichiers).
