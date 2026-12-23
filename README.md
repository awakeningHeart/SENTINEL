# SENTINEL

Système de suivi de flotte et de partage de situation opérationnelle, destiné à
des centres de commandement. Chaque véhicule embarque un terminal (GPS + modem)
qui transmet périodiquement sa position ; les opérateurs, depuis un poste de
commandement, visualisent la flotte sur une carte, échangent des messages
courts avec les équipages, reçoivent des alertes automatiques et rejouent
l'historique des déplacements.

**Statut : prototype / démonstrateur.** Aucune donnée ici n'est réelle ; voir
« Note de cadrage » plus bas.

## Contraintes qui dictent l'architecture

- **Connectivité faible et intermittente.** Le lien terminal → serveur peut
  tomber pendant des heures ; le système tolère les trous, les paquets en
  retard et hors ordre.
- **Hors-ligne au poste de commandement.** Serveur et fonds de carte tournent
  sans accès Internet — tuiles servies localement (MBTiles/PMTiles), aucune
  dépendance à une CDN publique en production.
- **Déploiement on-premise**, sur une machine unique, via Docker Compose.

Le détail de ces contraintes et les choix qu'elles imposent sont dans
[`ARCHITECTURE.md`](ARCHITECTURE.md).

## Démarrer

| Besoin                                                          | Aller à                                              |
| --------------------------------------------------------------- | ---------------------------------------------------- |
| Installer le poste de commandement (production, machine vierge) | [`docs/INSTALLATION.md`](docs/INSTALLATION.md)       |
| Utiliser l'écran opérateur au quotidien                         | [`docs/GUIDE_OPERATEUR.md`](docs/GUIDE_OPERATEUR.md) |
| Présenter le poste (course de démo reproductible, 10 min)       | [`docs/DEMONSTRATION.md`](docs/DEMONSTRATION.md)     |
| Développer sur le dépôt                                         | ci-dessous                                           |
| Comprendre l'architecture, les choix techniques                 | [`ARCHITECTURE.md`](ARCHITECTURE.md)                 |
| Sécurité (auth, réseau, sauvegardes, journal d'audit)           | [`SECURITY.md`](SECURITY.md)                         |
| Périmètre fonctionnel (MVP, hors périmètre)                     | [`PRD.md`](PRD.md)                                   |
| Suivi des tâches et journal de développement                    | [`TASKS.md`](TASKS.md)                               |

## Stack

Next.js 15 (App Router) + MapLibre GL · Express 4 + Socket.IO ·
PostgreSQL 16 + PostGIS · Prisma · pg-boss · Docker Compose.

## Développement

```bash
pnpm install
pnpm db:up            # docker compose up postgres + postgis
pnpm db:migrate
pnpm db:seed          # utilisateurs de démo, véhicules, zones
pnpm dev              # web + api + ingest en parallèle
pnpm sim -- --vehicles=12 --scenario=nominal
```

```bash
pnpm typecheck
pnpm test
pnpm test:e2e
```

Ports par défaut : frontend `3000`, backend `4000`, ingestion `4001`,
Postgres `5432`, tileserver `8080`.

## Structure du dépôt

```
apps/web/      Next.js — interface opérateur
apps/api/      Express — REST + Socket.IO
apps/ingest/   Service d'ingestion des terminaux (isolé)
packages/db/   Schéma Prisma, migrations, seed
packages/shared/  Types TS et schémas Zod partagés
tools/simulator/  Simulateur de flotte
tools/backup/  Sauvegarde/restauration chiffrées
docker/        Config des proxys TLS et du serveur de tuiles
docs/          Guides d'installation et d'utilisation
```

## Note de cadrage

Ce dépôt est un **démonstrateur technique**. Rien ici n'est homologué. Le
système ne produit aucune donnée d'emploi d'armement, de ciblage ou de
désignation d'objectif — c'est un outil de localisation, de logistique et de
coordination, hors de ce périmètre par construction . Un
déploiement opérationnel réel relève d'une autorisation de l'autorité
compétente et impose des exigences (homologation, chiffrement, certification
matérielle, chaîne d'approvisionnement) hors du périmètre de ce code — voir
[`SECURITY.md`](SECURITY.md) §8.
