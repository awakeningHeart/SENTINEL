# Guide d'installation — poste de commandement

Installation de la pile de production SENTINEL sur une machine unique, sans
accès Internet requis en fonctionnement. Ce guide part d'une
machine vierge et vise **moins de 30 minutes**, montre en main.

Pour développer sur le dépôt (`pnpm dev`, tests), voir plutôt le
[`README.md`](../README.md) — ce guide-ci couvre uniquement le déploiement
`docker-compose.prod.yml`.

## Installation simplifiée (recommandée)

Un seul script enchaîne toutes les étapes ci-dessous — génération des
secrets, certificats, construction des images, démarrage, base de données —
en une seule commande. Aucune connaissance en ligne de commande au-delà de
« ouvrir un terminal et taper une ligne » n'est nécessaire.

1. Installer [Docker Desktop](https://docs.docker.com/get-docker/) et
   [Node.js](https://nodejs.org) (version indiquée dans [`.nvmrc`](../.nvmrc))
   — les deux seuls programmes à poser à la main, avec leurs propres
   installeurs graphiques.
2. Ouvrir un terminal à la racine du dépôt (Git Bash sous Windows, Terminal
   sous macOS/Linux) et lancer :

   ```bash
   ./tools/install/install.sh
   ```

   Pour un poste joint par une adresse ou un nom précis plutôt que
   `localhost` (le cas d'un serveur sur le réseau local, pas d'un simple
   essai sur cette machine) :

   ```bash
   ./tools/install/install.sh 192.168.1.10
   ./tools/install/install.sh poste.exemple.local
   ```

3. Attendre — le script annonce chaque étape, télécharge et construit ce
   qu'il faut, puis affiche l'adresse à ouvrir dans un navigateur ainsi que
   les comptes de démonstration. **Noter les mots de passe affichés à ce
   moment : ils ne sont plus jamais réaffichés.**

C'est tout. Le script vérifie d'abord que Docker et Node.js sont bien
installés et dit clairement lequel manque, le cas échéant, plutôt que
d'échouer au milieu de l'installation. Il est rejouable sans risque : relancé
une seconde fois (après une coupure de courant, un Docker qui n'était pas
démarré), il ne refait que ce qui manque et ne touche jamais à une valeur déjà
personnalisée à la main dans `.env`.

### Rouvrir le poste ensuite

Sous Windows, `install.sh` pose automatiquement une icône **SENTINEL** sur le
bureau. C'est le seul geste à montrer à qui utilisera ce poste au quotidien :
un double-clic démarre Docker si besoin, vérifie que les services répondent,
puis ouvre le navigateur directement sur la bonne page — sans jamais passer
par un terminal. Le script derrière (`tools/install/start-sentinel.ps1`,
lancé par `start-sentinel.bat`) attend que le site réponde pour de vrai avant
d'ouvrir le navigateur ; si quelque chose bloque plus d'une minute, la
fenêtre reste ouverte avec un message clair plutôt que de se refermer sur une
erreur muette.

Pour poser l'icône séparément (poste déjà installé, ou icône supprimée par
erreur) :

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/install/create-desktop-shortcut.ps1
```

## En cas de problème, ou pour comprendre ce que fait le script

Ce qui suit est le détail, étape par étape, de ce que
`tools/install/install.sh` exécute — utile pour diagnostiquer un blocage, ou
pour qui préfère garder la main sur chaque commande.

### 1. Prérequis (≈ 5 min)

- **Docker Engine + Docker Compose v2**, seule dépendance sur l'hôte. Testé
  avec Docker 29 / Compose v5 ; toute version récente de Compose v2 convient.
  Vérifier :

  ```bash
  docker --version
  docker compose version
  ```

- **Node.js 22 et pnpm**, uniquement pour lancer les migrations et le seed
  depuis l'hôte (§7 ci-dessous) — l'application elle-même tourne entièrement
  en conteneurs. Version exacte dans [`.nvmrc`](../.nvmrc). `pnpm` s'active
  avec `corepack enable`, fourni avec Node.js.
- Un terminal capable d'exécuter des scripts Bash (Git Bash sous Windows,
  natif sous Linux/macOS).
- Une machine avec au moins 4 Go de RAM libres et quelques gigaoctets de
  disque (images Docker + tuiles cartographiques).

### 2. Récupérer le dépôt (≈ 1 min)

```bash
git clone <url-du-depot> sentinel
cd sentinel
```

### 3. Configurer l'environnement (≈ 5 min)

```bash
cp .env.example .env
```

Éditer `.env` et renseigner au minimum les valeurs **sans défaut** — le
démarrage échoue tant qu'elles manquent (`env.ts`, validé par Zod à chaque
service) :

| Variable                 | Comment la produire                                                              |
| ------------------------ | -------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`      | `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"` |
| `JWT_SECRET`             | `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `BACKUP_ENCRYPTION_KEY`  | `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `WEB_ORIGIN`             | Origine HTTPS publique du poste, ex. `https://192.168.1.10`                      |
| `NEXT_PUBLIC_API_URL`    | Même hôte, port API TLS, ex. `https://192.168.1.10:8443`                         |
| `NEXT_PUBLIC_SOCKET_URL` | Identique à `NEXT_PUBLIC_API_URL` (même origine, Socket.IO partage le port REST) |

Chaque variable est commentée dans `.env.example` — s'y référer en cas de
doute plutôt que de deviner. (`tools/install/configure-env.mjs` fait tout
cela automatiquement — c'est ce que `install.sh` appelle à l'étape 2 de la
version simplifiée ci-dessus.)

### 4. Générer des certificats TLS de démonstration (≈ 1 min)

```bash
bash tools/tls/generate-self-signed.sh <adresse-ou-nom-du-poste>
```

Écrit `docker/tls/hq.{crt,key}` et `docker/tls/terminals.{crt,key}`, un
certificat par réseau (SECURITY.md §4). **Auto-signé, pour évaluer
uniquement** — le navigateur affichera un avertissement à accepter une fois ;
un déploiement réel dépose ses propres certificats sous ces mêmes noms de
fichiers (voir l'en-tête du script).

### 5. Construire et démarrer la pile (≈ 10 min, dominé par le premier build)

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml build
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

Sept conteneurs démarrent : `postgres`, `tileserver`, `api`, `ingest`, `web`,
`proxy-hq` (web + API en TLS), `proxy-terminals` (ingestion en TLS, réseau
isolé — SECURITY.md §4). Vérifier :

```bash
docker compose ps
```

Tous à l'état `running` (ou `healthy` pour `postgres`) avant de continuer.

### 6. Tuiles cartographiques (≈ 5 min, une fois)

Le fond de carte est servi localement, sans dépendance à une CDN. Si
`tools/tiles/build.sh` n'a pas déjà été exécuté sur cette machine :

```bash
pnpm install
pnpm tiles:assets     # sprites, polices
pnpm tiles:build      # tuiles vectorielles (MBTiles)
```

`tileserver` (déjà démarré à l'étape 5) sert directement le résultat — aucun
redémarrage nécessaire.

### 7. Migrations et données de démonstration (≈ 3 min)

Lancées depuis l'hôte, pas depuis un conteneur (`postgres` reste publié sur
la boucle locale pour cela — voir l'en-tête de `docker-compose.prod.yml`) :

```bash
pnpm db:deploy    # applique les migrations
pnpm db:seed      # comptes de démonstration, véhicules, zones
```

`pnpm db:seed` affiche les identifiants et mots de passe générés — **à
recueillir immédiatement**, ils ne sont pas réaffichés. Chaque compte doit
changer son mot de passe à la première connexion (`mustChangePassword`,
SECURITY.md §1).

### 8. Vérifier

Ouvrir `https://<adresse-du-poste>/` (le port `443` par défaut,
`WEB_TLS_PORT` dans `.env`) : l'écran de connexion doit s'afficher. Se
connecter avec l'un des comptes du seed, changer le mot de passe imposé, et
retrouver le tableau de bord.

Sans trafic de véhicules, la flotte apparaît vide ou « hors ligne » — normal,
aucun terminal réel n'est encore raccordé. Pour peupler l'écran avec un
trafic simulé (démonstration uniquement, à arrêter avant tout usage réel) :

```bash
pnpm sim -- --vehicles=12 --scenario=nominal
```

### 9. Sauvegardes

`tools/backup/backup.sh` chiffre un `pg_dump` sur l'hôte
(`BACKUP_ENCRYPTION_KEY`, §3 ci-dessus) et applique la rotation
`BACKUP_RETENTION_DAYS`. À planifier via `cron` — voir
`tools/backup/crontab.example`. Restauration et procédure testée :
`tools/backup/restore.sh` (par défaut vers une base distincte
`sentinel_restore_test`, jamais la base en service sans `--confirm`
explicite).

## Ce qui n'est pas couvert ici, et pourquoi

- **Renouvellement automatique de certificat (ACME/Let's Encrypt) :**
  incompatible avec un fonctionnement sans Internet — un
  déploiement réel fournit ses propres certificats sous `docker/tls/`.
- **Haute disponibilité** (répliques, bascule de base) : hors du périmètre
  d'un déploiement « machine unique ».
- **Raccordement de terminaux matériels réels :** le simulateur (§8
  ci-dessus) est le seul générateur de trafic pour ce démonstrateur ;
  l'interface d'ingestion existe pour recevoir un protocole matériel réel,
  mais son intégration sort du périmètre de ce dépôt (SECURITY.md §8).

Pour l'usage quotidien de l'écran opérateur une fois le poste installé, voir
[`GUIDE_OPERATEUR.md`](GUIDE_OPERATEUR.md).
