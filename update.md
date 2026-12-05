# GrosFront : tout ce qui a été fait

GrosFront est un fork privé d'OpenFront, fait pour toi et tes amis. Le code est
sur https://github.com/Macsig74/GrosFront (branche de travail `feature/airports`,
`main` toujours alignée dessus). Le jeu tourne sur ton Raspberry Pi à
**https://jeu.pinkyblinders.fr**.

## 1. Le jeu

### Aéroports et avions

- **Aéroport** : nouveau bâtiment, constructible sur son propre territoire. Chaque
  aéroport coûte plus cher que le précédent (750 k, puis +750 k par aéroport, plafond
  3 M). Sa portée grandit avec son niveau.
- **Avions cargo** : partent d'un aéroport vers un autre et rapportent de l'or aux
  deux propriétaires. Rien ne part vers un aéroport hors de portée ou sous embargo.
- **Parachutistes** : un avion décolle de l'aéroport le plus proche dont la portée
  couvre la cible, vole en ligne droite et largue les troupes. Pas besoin de côte.
  10 % des troupes sont perdues au saut. 3 avions de parachutistes maximum en vol.
- **Avions de chasse** : abattent les avions de parachutistes ennemis (et tuent
  toutes les troupes à bord). Ils laissent les avions amis tranquilles, et
  s'écrasent si leur dernier aéroport disparaît.
- L'aéroport et l'avion de chasse sont dans la **barre de construction rapide**
  en jeu.

### Correction des parachutistes : la tête de pont (commit `9818c6d`)

- **Problème** : un largage en plein territoire ennemi donne une zone sans côte ni
  terre libre autour. La règle d'annexion du jeu donne alors la zone à l'ennemi qui
  l'entoure, quel que soit le nombre de troupes (même 2 M).
- **Solution** : la zone de largage est protégée **2 minutes** (`paratrooperBeachheadTicks`,
  1200 ticks). Pendant ce temps tes troupes doivent s'étendre vers une côte, de la
  terre libre ou ton territoire. Sinon la règle normale reprend.
- Fichiers : `ParatrooperExecution.ts` (reste actif après l'atterrissage),
  `PlayerExecution.ts` (`isShieldedBeachhead`), `EngineConfig.ts`.
- Les sauvegardes de parties passent en version 2 pour l'avion, avec une migration
  pour les anciennes.
- Tests dans `tests/Airport.test.ts` : la zone tient, elle tombe une fois la
  protection finie, la protection ne couvre que la poche du largage, et une
  sauvegarde en cours de protection se recharge bien. Sans la correction, le premier
  test échoue.

## 2. L'interface

- Accueil réduit à l'essentiel : **pseudo + Solo / Créer / Rejoindre**.
- Nouveau style « carte d'état-major » militaire (kaki, sable, cadres à coins,
  quadrillage).
- Titre de l'onglet : « GrosFront ».
- **Publicités supprimées** : plus de popup Admiral / Playwire (`window.adsEnabled = false`).

## 3. Hébergement sur le Raspberry Pi

### Architecture

```
ami ──HTTPS──> ta box (ports 80, 443) ──> Pi : Caddy (certificat) ──> jeu
```

- Pas de Cloudflare Tunnel, pas d'API OpenFront : GrosFront ne dépend que du Pi.
- Les boutons **Créer / Rejoindre** ne sont plus jamais grisés : la liste de
  serveurs d'OpenFront est désactivée (drapeau `serverListApiEnabled = false`),
  et les tests qui simulent une panne l'activent eux-mêmes
  (`enableServerListApiForTests()`).
- **HTTPS** : certificat Let's Encrypt obtenu par Caddy.
- **Domaine** : `pinkyblinders.fr`, DNS chez Cloudflare. Il faut garder un
  enregistrement `A` nommé `jeu` vers ton IP publique, en **« DNS only »**
  (nuage gris). Si ton IP publique change, mets cet enregistrement à jour.
- **Box** : ports 80 et 443 redirigés vers le Pi (`192.168.1.115`).

### Image Docker

- Le Pi ne compile rien. **GitHub Actions** construit l'image `linux/arm64` à chaque
  push sur `main` (`.github/workflows/grosfront-image.yml`) et la publie sur
  `ghcr.io/macsig74/grosfront`. Compter 10 à 25 minutes.
- Le `Dockerfile` a une étape de compilation `build-base` qui tourne sur la machine
  de GitHub (pas en émulation), pour que Vite reste rapide.
- Les actions GitHub du workflow ont été mises à jour (checkout v7, buildx v4, etc.).
- Les workflows d'OpenFront inutiles ont été supprimés ; `ci.yml` (les tests) reste.

### Fichiers du Pi

- `selfhost/pi/docker-compose.yml` : services `game` et `caddy`.
- `selfhost/pi/env.example`, `selfhost/pi/README.md` (guide pas à pas),
  `selfhost/Caddyfile`, `selfhost/README.md`.

## 4. Le Pi aujourd'hui

- Machine : `serverMaxime`, ARM64, Raspberry Pi OS, utilisateur `admin`.
- Dépôt : `~/grosfront/GrosFront`, compose dans `selfhost/pi`.
- Docker : ton utilisateur est dans le groupe `docker`, le service démarre avec le Pi.
- Les deux conteneurs redémarrent seuls après une coupure (`restart: unless-stopped`).
- **Dernière mise à jour faite** (5 décembre 2026) : version `9818c6d`, avec la
  correction des parachutistes. Disque 28 % utilisé, environ 2,8 Go de mémoire libre.

### Mettre à jour plus tard

1. Pousser le code sur `main` et attendre que l'action GitHub « GrosFront image » soit verte.
2. Sur le Pi :
   ```sh
   cd ~/grosfront/GrosFront/selfhost/pi
   git pull
   docker compose pull && docker compose up -d
   docker image prune -f
   ```
   Le jeu est coupé quelques secondes et les parties en cours sont interrompues.
3. Recharger la page avec **Ctrl+F5**.

### Commandes utiles

```sh
docker compose ps                 # état des conteneurs
docker compose logs -f game       # journaux du jeu
docker compose logs caddy         # certificat et HTTPS
docker compose restart game       # redémarrer le jeu
docker stats                      # mémoire et processeur
```

## 5. Autres travaux

- **Ménage du PC** : audit de l'espace disque, suppression de VirtualBox, des
  exports Android, d'Ollama et des caches npm, Gradle et Rust.
- **Tests** : la CI est verte sur `main`. Un test de titre d'onglet a été corrigé
  (« GrosFront » au lieu de « OpenFront »).

## 6. Sécurité : à faire de ton côté

- **Change le mot de passe de l'utilisateur `admin` du Pi** (`passwd`). Il a été
  écrit dans la conversation avec Claude.
- Option : installer une clé SSH pour ne plus dépendre du mot de passe. Une clé
  dédiée existe sur le PC (`~/.ssh/id_ed25519_claude_pi`). La partie publique doit
  être ajoutée dans `~/.ssh/authorized_keys` du Pi. Pour la retirer ensuite :
  `sed -i '/claude-code@pc-maxime/d' ~/.ssh/authorized_keys`.
- Option : protéger le site par un mot de passe commun via `basic_auth` dans
  `selfhost/Caddyfile` (voir `selfhost/pi/README.md`).

## 7. Idées pas encore faites

- Raccourcis clavier pour l'aéroport et l'avion de chasse.
- Comportement des nations (IA) avec les aéroports : encore à faire.
- Régler la durée de la tête de pont si 2 minutes est trop court ou trop long.
