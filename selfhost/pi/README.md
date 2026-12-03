# GrosFront sur un Raspberry Pi (tunnel Cloudflare)

Ce guide fait tourner le serveur chez toi, sur un **Raspberry Pi 4 (4 Go ou plus)**.
Tes amis y jouent en HTTPS depuis chez eux. **Rien n'est à ouvrir sur ta box** :
le Pi se connecte lui-même à Cloudflare, qui sert le site.

Le Pi ne compile rien. GitHub Actions construit l'image pour le Pi
(`.github/workflows/grosfront-image.yml`) à chaque push sur `main`, et le Pi
se contente de la télécharger.

```
ami ──HTTPS──> Cloudflare ──tunnel──> Pi : cloudflared ─┬─> game      (le jeu)
                                                        └─> api-stub  (répond 404)
```

## Ce qu'il te faut

- Un **Raspberry Pi 4** (4 ou 8 Go), une carte microSD d'au moins 16 Go ou un
  SSD en USB, et de préférence un câble Ethernet.
- Un **nom de domaine** (environ 1 à 10 €/an, chez OVH, Gandi, Porkbun ou
  Cloudflare lui-même).
- Un **compte Cloudflare** gratuit.

### Le jeu sur un sous-domaine

Le jeu n'occupe que **deux sous-domaines** de ton domaine. Le domaine
lui-même (`exemple.fr`) et ses autres sous-domaines restent libres pour
autre chose :

| Adresse          | Sert à                                    |
| ---------------- | ----------------------------------------- |
| `jeu.exemple.fr` | le jeu (tu choisis le nom : `jeu`, `gf`…) |
| `api.exemple.fr` | l'API factice qui répond 404 (nom imposé) |

Dans `.env`, `SITE_DOMAIN` reste **le domaine nu** (`exemple.fr`) : c'est de
lui que le jeu déduit l'adresse `api.exemple.fr`. Le nom du sous-domaine du
jeu, lui, ne se règle que dans le tunnel (étape 4).

> ⚠️ Ne mets pas `SITE_DOMAIN=jeu.exemple.fr` : le jeu appellerait alors
> `api.jeu.exemple.fr`, et le certificat gratuit de Cloudflare ne couvre qu'un
> niveau de sous-domaine. Pas de certificat, donc « Créer » et « Rejoindre »
> restent grisés.
>
> Le nom `api` est imposé par le jeu : s'il sert déjà à autre chose sur ton
> domaine, ce guide ne marche pas tel quel. Dis-le avant de commencer.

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

## 3. Mettre ton domaine sur Cloudflare

Si ton domaine est **déjà sur Cloudflare** (acheté chez eux, ou déjà
ajouté), saute cette étape.

1. Sur cloudflare.com, clique sur **Add a domain**, entre ton domaine et
   choisis l'offre **Free**.
2. Cloudflare recopie les enregistrements DNS existants du domaine. **Vérifie
   la liste avant de continuer** : si ton domaine sert déjà à autre chose (un
   site, des mails), ses enregistrements doivent y être, sinon cet autre
   service tombera au changement de serveurs de noms. Ajoute à la main ceux
   qui manquent (copie-les depuis l'interface de ton registrar).
3. Cloudflare te donne **deux serveurs de noms** (`xxx.ns.cloudflare.com`).
   Chez le site où tu as acheté le domaine, remplace ses serveurs DNS par
   ces deux-là.
4. Attends que Cloudflare affiche le domaine comme **Active** (de quelques
   minutes à quelques heures).

## 4. Créer le tunnel

1. Dans Cloudflare : **Zero Trust → Networks → Tunnels → Create a tunnel**,
   type **Cloudflared**, nom `grosfront`.
2. À l'écran « Install connector », choisis Docker. Dans la commande affichée,
   **copie seulement la longue suite après `--token`**. C'est ton
   `TUNNEL_TOKEN`. Ne lance pas la commande : Docker Compose s'en chargera.
3. Onglet **Public Hostnames**, ajoute **deux** routes :

   | Subdomain | Domain       | Type | URL           |
   | --------- | ------------ | ---- | ------------- |
   | `jeu`     | `exemple.fr` | HTTP | `game:80`     |
   | `api`     | `exemple.fr` | HTTP | `api-stub:80` |

   Le **Type** est bien `HTTP` : c'est la liaison entre le tunnel et le Pi.
   Tes amis, eux, arrivent en HTTPS, que Cloudflare fournit tout seul.

   `game` et `api-stub` sont les noms des services dans `docker-compose.yml` :
   cloudflared les trouve tout seul sur le réseau Docker.

## 5. Autoriser le Pi à télécharger l'image

L'image est publiée sur `ghcr.io/macsig74/grosfront`. Si elle est privée, le
Pi doit se connecter :

1. Sur GitHub : **Settings → Developer settings → Personal access tokens →
   Tokens (classic) → Generate new token**. Coche **uniquement
   `read:packages`**.
2. Sur le Pi :
   ```sh
   docker login ghcr.io -u Macsig74
   # Password : colle le jeton (rien ne s'affiche, c'est normal)
   ```

Si l'image est publique, tu peux sauter cette étape.

## 6. Lancer GrosFront

```sh
git clone --depth 1 https://github.com/Macsig74/GrosFront.git
cd GrosFront/selfhost/pi
cp env.example .env
nano .env        # remplis SITE_DOMAIN et TUNNEL_TOKEN, puis Ctrl+O, Entrée, Ctrl+X
docker compose up -d
```

Le premier démarrage télécharge environ 400 Mo. Vérifie ensuite :

```sh
docker compose ps          # game, api-stub et cloudflared : "running"
```

Puis, depuis n'importe quel navigateur :

- `https://jeu.exemple.fr` affiche la page d'accueil de GrosFront ;
- `https://api.exemple.fr` affiche une **page vide en 404**. C'est voulu.

Dans le jeu, le bouton **Créer** ne doit plus être grisé. Crée un lobby et
envoie le lien à un ami.

## Mettre à jour

À chaque push sur `main`, GitHub construit une nouvelle image (environ 15 à
25 minutes, à suivre dans l'onglet **Actions** du dépôt). Ensuite, sur le Pi :

```sh
cd ~/GrosFront/selfhost/pi
docker compose pull && docker compose up -d
docker image prune -f      # supprime les anciennes images
```

Pour revenir à une version précédente, mets `GROSFRONT_TAG=sha-xxxxxxx`
(le tag est visible dans GitHub → Packages) dans `.env`, puis lance
`docker compose up -d`.

## Dépannage

| Symptôme                                              | Où regarder                                                                                                                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Le site ne répond pas (erreur Cloudflare 1033 ou 502) | `docker compose logs cloudflared` : jeton faux, ou tunnel pas « Healthy » dans Zero Trust                                                                           |
| Le site répond, mais erreur 502                       | `docker compose logs -f game` : le jeu a peut-être planté au démarrage                                                                                              |
| « Créer » et « Rejoindre » sont grisés                | Ouvre `https://api.exemple.fr` : il faut un 404, pas une erreur de certificat ou de connexion. Vérifie la 2ᵉ route du tunnel et que `SITE_DOMAIN` est le domaine nu |
| `docker compose pull` affiche `denied`                | Refais l'étape 5 (`docker login ghcr.io`)                                                                                                                           |
| `no matching manifest for linux/arm/v7`               | Le Pi est en 32 bits : réinstalle en 64 bits (étape 1)                                                                                                              |

Commandes utiles :

```sh
docker compose logs -f game       # journaux du jeu en direct (Ctrl+C pour quitter)
docker compose restart game       # redémarrer le jeu
docker compose down               # tout arrêter
docker stats                      # mémoire et CPU utilisés
```

Les conteneurs redémarrent seuls après une coupure de courant
(`restart: unless-stopped`), puisque Docker démarre avec le Pi.
