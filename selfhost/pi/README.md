# GrosFront sur un Raspberry Pi (ports ouverts sur la box)

Ce guide fait tourner le serveur chez toi, sur un **Raspberry Pi 4 (4 Go ou
plus)**. Tes amis y jouent en HTTPS depuis chez eux, à une adresse comme
`https://jeu.exemple.fr`. Ni Cloudflare, ni API : GrosFront n'a besoin que du
Pi.

Le Pi ne compile rien. GitHub Actions construit l'image pour le Pi
(`.github/workflows/grosfront-image.yml`) à chaque push sur `main`, et le Pi
se contente de la télécharger.

```
ami ──HTTPS──> ta box (ports 80, 443) ──> Pi : caddy (certificat) ──> game
```

## Ce qu'il te faut

- Un **Raspberry Pi 4** (4 ou 8 Go), une carte microSD d'au moins 16 Go ou un
  SSD en USB, et de préférence un câble Ethernet.
- Un **nom de domaine**. Le jeu prend un seul sous-domaine (`jeu.exemple.fr`) ;
  le reste du domaine reste libre pour autre chose.
- L'accès à l'interface de ta **box**, pour ouvrir les ports **80** et **443**.

## 1. Préparer le Pi

1. Sur ton PC, installe **Raspberry Pi Imager**, puis choisis
   **Raspberry Pi OS Lite (64-bit)**.
2. Dans les réglages (la roue dentée) : définis un nom d'utilisateur et un mot
   de passe, **active SSH**, et ajoute le Wi-Fi si tu n'as pas de câble.
3. Démarre le Pi et connecte-toi depuis ton PC : `ssh tonnom@raspberrypi.local`
4. Vérifie que le système est bien en 64 bits :
   ```sh
   uname -m      # doit afficher : aarch64
   ```
   S'il affiche `armv7l`, tu as installé la version 32 bits : refais l'étape 1.
5. Mets-le à jour :
   ```sh
   sudo apt update && sudo apt full-upgrade -y && sudo reboot
   ```

## 2. Installer Docker

```sh
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
exit
```

Reconnecte-toi en SSH, puis vérifie : `docker run --rm hello-world`.

## 3. Ouvrir les ports sur ta box

1. **Donne une adresse fixe au Pi sur ton réseau.** Dans l'interface de ta
   box, cherche « baux DHCP » ou « réservation d'adresse », et réserve une
   adresse au Pi (par exemple `192.168.1.50`). Pour voir son adresse
   actuelle, tape `hostname -I` sur le Pi.
2. **Redirige deux ports vers cette adresse**, en TCP :

   | Port externe | Port interne | Vers            |
   | ------------ | ------------ | --------------- |
   | 80           | 80           | l'adresse du Pi |
   | 443          | 443          | l'adresse du Pi |

   Le port 80 sert aussi à Caddy pour obtenir le certificat HTTPS : ouvre-le
   même si tu ne comptes utiliser que le HTTPS.

3. **Note ton adresse IP publique** : sur le Pi, tape `curl -4 ifconfig.me`.
   C'est elle que tes amis atteindront.

> ⚠️ **IP partagée.** Certains opérateurs (Free notamment) donnent par défaut
> une IPv4 partagée entre plusieurs clients, et les ports 80 et 443 ne
> peuvent alors pas être redirigés. Chez Free, demande une « IPv4 fixe
> full-stack » dans ton espace abonné (gratuit). Si l'IP publique affichée
> par ta box diffère de celle de `ifconfig.me`, c'est ce cas-là.

## 4. Pointer le sous-domaine vers chez toi

Chez le site où tu as acheté le domaine (Hostinger, OVH…), dans la zone
**DNS** :

1. Vérifie que le domaine utilise bien **les serveurs de noms de ce site**
   (et non ceux d'un autre service).
2. Ajoute un enregistrement :

   | Type | Nom   | Valeur                    | TTL  |
   | ---- | ----- | ------------------------- | ---- |
   | `A`  | `jeu` | ton IP publique (étape 3) | 3600 |

   Le nom `jeu` donne `jeu.exemple.fr`. Tu peux en choisir un autre.

3. Vérifie depuis ton PC (quelques minutes après) :
   ```sh
   nslookup jeu.exemple.fr
   ```
   La réponse doit être ton IP publique.

> Si ton IP publique change un jour (redémarrage de box, changement
> d'offre), le site ne répondra plus : mets à jour cet enregistrement `A`
> avec la nouvelle IP.

## 5. Autoriser le Pi à télécharger l'image

L'image est publiée sur `ghcr.io/macsig74/grosfront`. **Le plus simple** : sur
GitHub, ton profil → **Packages** → `grosfront` → **Package settings** →
**Change visibility** → **Public**.

Pour la garder privée, crée sur GitHub un jeton classique (**Settings →
Developer settings → Personal access tokens → Tokens (classic)**) avec
**uniquement `read:packages`**, puis sur le Pi :

```sh
docker login ghcr.io -u Macsig74
# Password : colle le jeton (rien ne s'affiche, c'est normal)
```

## 6. Lancer GrosFront

```sh
git clone --depth 1 https://github.com/Macsig74/GrosFront.git
cd GrosFront/selfhost/pi
cp env.example .env
nano .env        # mets SITE_DOMAIN=jeu.exemple.fr, puis Ctrl+O, Entrée, Ctrl+X
docker compose up -d
```

Le premier démarrage télécharge environ 400 Mo. Vérifie ensuite :

```sh
docker compose ps             # game et caddy : "running"
docker compose logs caddy     # cherche "certificate obtained successfully"
```

Puis ouvre `https://jeu.exemple.fr` : la page d'accueil de GrosFront doit
s'afficher. Crée un lobby avec **Créer** et envoie le lien à un ami.

> Teste depuis ton **téléphone en 4G** (Wi-Fi coupé). Beaucoup de box ne
> savent pas renvoyer vers ton réseau une connexion qui en part : depuis chez
> toi, l'adresse peut sembler morte alors qu'elle marche pour tes amis.

## Mettre à jour

À chaque push sur `main`, GitHub construit une nouvelle image (environ 10 à
25 minutes, à suivre dans l'onglet **Actions** du dépôt). Ensuite, sur le Pi :

```sh
cd ~/GrosFront/selfhost/pi
git pull                    # au cas où cette configuration a changé
docker compose pull && docker compose up -d
docker image prune -f       # supprime les anciennes images
```

Pour revenir à une version précédente, mets `GROSFRONT_TAG=sha-xxxxxxx`
(le tag est visible dans GitHub → Packages) dans `.env`, puis lance
`docker compose up -d`.

## Bouton « Envoyer sur Discord » (facultatif)

Dans le salon d'un hôte, ce bouton poste le lien pour rejoindre dans un salon
Discord. Il faut un **webhook** : dans Discord, réglages du salon → Intégrations
→ Webhooks → Nouveau webhook → Copier l'URL.

Sur le Pi, mets-la dans `selfhost/pi/.env` (ce fichier n'est jamais envoyé sur
GitHub) :

```sh
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

puis `docker compose up -d`. Sans cette ligne, le bouton répond que Discord n'est
pas configuré. L'URL n'est lue que par le serveur : le site ne la voit jamais.
Qui possède cette URL peut écrire dans le salon : si elle fuit, supprime le
webhook dans Discord et recrées-en un.

## Protéger l'accès par un mot de passe (facultatif)

Le site est public : quiconque connaît l'adresse peut jouer. Pour le réserver
à tes amis, ajoute un mot de passe commun. Sur le Pi :

```sh
docker compose run --rm caddy caddy hash-password --plaintext 'ton-mot-de-passe'
```

Puis dans `selfhost/Caddyfile`, décommente le bloc `basic_auth` et colle le
résultat à la place de `<paste-the-hash-here>`. Termine par
`docker compose restart caddy`.

## Dépannage

| Symptôme                                | Où regarder                                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Le site ne répond pas depuis la 4G      | Ports 80/443 redirigés vers la bonne adresse du Pi ? Enregistrement `A` sur la bonne IP (`nslookup`) ? IP partagée (étape 3) ? |
| Erreur de certificat dans le navigateur | `docker compose logs caddy` : Let's Encrypt doit joindre le Pi sur le port 80 depuis Internet                                  |
| Le site répond, mais erreur 502         | `docker compose logs -f game` : le jeu a peut-être planté au démarrage                                                         |
| `docker compose pull` affiche `denied`  | Refais l'étape 5                                                                                                               |
| `no matching manifest for linux/arm/v7` | Le Pi est en 32 bits : réinstalle en 64 bits (étape 1)                                                                         |

Commandes utiles :

```sh
docker compose logs -f game       # journaux du jeu en direct (Ctrl+C pour quitter)
docker compose restart game       # redémarrer le jeu
docker compose down               # tout arrêter
docker stats                      # mémoire et CPU utilisés
```

Les conteneurs redémarrent seuls après une coupure de courant
(`restart: unless-stopped`), puisque Docker démarre avec le Pi.
